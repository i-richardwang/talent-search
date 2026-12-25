import "@tanstack/react-start/server-only";
import { isDeepStrictEqual } from "node:util";
import { contactRanges } from "#/kernel/contact";
import { DomainError } from "#/kernel/errors";
import {
	AMBIGUOUS_DRAFT,
	type AmbiguousDraft,
	bindPerson,
	type CopilotDraftChange,
	type CopilotProposalSource,
	type CopilotResume,
	type CopilotStoredProposal,
	type DraftUpdate,
	obsoleteRevision,
	proposalPerson,
	proposalRows,
	WORKSPACE_OPS_MAX,
	type WorkspaceOp,
	workspaceOp,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { planCommands } from "../executor";

type Row = ReturnType<typeof proposalRows>[number];
type Pending = CopilotStoredProposal["ambiguous"][number];
type Addition = { source?: CopilotProposalSource } & (
	| { op: WorkspaceOp }
	| { item: Pending }
);
export type DraftEdit = CopilotDraftChange | DraftUpdate | Addition;

export const staleDraft = () =>
	new DomainError("待办内容已变化，请查看当前未完成的事项");

export function anchorSources(
	proposal: CopilotStoredProposal | null,
	userMessageId: number,
) {
	if (!proposal?.sources) return proposal;
	const sources = Object.fromEntries(
		Object.entries(proposal.sources).map(([key, source]) => [
			key,
			source.messageId ? source : { ...source, messageId: userMessageId },
		]),
	);
	return { ...proposal, sources };
}

/** 旧会话的两组数组只在读写边界转换，编辑、预检与提交都用同一个行号。 */
export function proposalFromRows(
	original: CopilotStoredProposal,
	rows: Row[],
): CopilotStoredProposal {
	const fixed = rows.filter((row) => !row.item);
	const picks = rows.filter((row) => row.item);
	const keys = [...fixed, ...picks].map((row) => row.key);
	const completed = original.completed?.filter((row) => keys.includes(row.key));
	const sources = Object.fromEntries(
		Object.entries(original.sources ?? {}).filter(([key]) =>
			keys.includes(key),
		),
	);
	return {
		...(original.originId && { originId: original.originId }),
		...(original.revision && { revision: original.revision }),
		...(original.nextRow && { nextRow: original.nextRow }),
		...(original.privateOmitted && { privateOmitted: true }),
		...(completed?.length && { completed }),
		...(Object.keys(sources).length && { sources }),
		keys,
		operations: fixed.flatMap((row) => row.op ?? []),
		previews: fixed.flatMap(({ preview }, index) =>
			preview ? [{ ...preview, index }] : [],
		),
		ambiguous: picks.flatMap(({ item, preview }) =>
			item ? [{ ...item, preview }] : [],
		),
		digest: null,
	};
}

function fixedFields(op: WorkspaceOp) {
	switch (op.kind) {
		case "record_touch":
		case "revise_touch": {
			const { touch, ...fixed } = op;
			return fixed;
		}
		case "list_upsert_member": {
			const { stage, note, ...fixed } = op;
			return fixed;
		}
		default:
			return op;
	}
}

const sameTarget = (a: WorkspaceOp, b: WorkspaceOp) =>
	isDeepStrictEqual(fixedFields(a), fixedFields(b));

function applyUpdate(
	op: WorkspaceOp | AmbiguousDraft,
	{ set = {}, clear = [] }: DraftUpdate,
) {
	const { stage, note, appendNotes, ...fields } = set;
	if (
		op.kind === "list_upsert_member" &&
		!clear.length &&
		!appendNotes &&
		!Object.keys(fields).length
	) {
		return {
			...op,
			...(stage && { stage }),
			...(note && { note: [op.note, note].filter(Boolean).join("\n") }),
		};
	}
	if (
		(op.kind !== "record_touch" && op.kind !== "revise_touch") ||
		stage !== undefined ||
		note !== undefined
	)
		throw new DomainError("这一项不支持这样的修改");
	const touch: Record<string, unknown> = { ...op.touch, ...fields };
	for (const name of clear) {
		if (name in fields) throw new DomainError("同一项不能同时填写和清空");
		touch[name] = null;
	}
	if (appendNotes) {
		const name = op.kind === "record_touch" ? "notes" : "appendNotes";
		touch[name] = [touch[name], appendNotes].filter(Boolean).join("\n");
	}
	return { ...op, touch };
}

function replaceOperation(row: Row, value: unknown) {
	const parsed = workspaceOp.safeParse(value);
	if (!parsed.success || obsoleteRevision(parsed.data))
		throw new DomainError("修改后的内容不完整或有冲突，请核对日期和备注");
	const op = parsed.data;
	if (row.item) {
		if (op.kind === "set_owner" && op.mutation.action !== "assign") {
			const { personId: _, ...mutation } = op.mutation;
			row.item.draft = { kind: op.kind, mutation };
		} else if (
			op.kind === "record_touch" ||
			op.kind === "list_upsert_member" ||
			op.kind === "list_remove_member"
		) {
			const { personId: _, ...draft } = op;
			row.item.draft = draft;
		} else throw staleDraft();
	}
	row.op = op;
}

function changePerson(row: Row, personId: string, rows: Row[]) {
	const group = row.item?.groupKey;
	const linked = group ? rows.filter((r) => r.item?.groupKey === group) : [row];
	for (const r of linked) {
		if (
			r.done ||
			r.item?.boundBy ||
			rows.some((item) => item.item?.boundBy === r.key)
		)
			throw new DomainError("人选与已确认的操作不一致");
		if (r.op && proposalPerson(r.op) === personId) continue;
		const notes =
			r.op?.kind === "record_touch"
				? r.op.touch.notes
				: r.op?.kind === "list_upsert_member"
					? r.op.note
					: null;
		if (notes && contactRanges(notes.normalize("NFKC")).length)
			throw new DomainError("请先移除备注中的联系方式，换人后重新核对");
		if (r.item) {
			r.item.selectedPersonId = personId;
			r.op = bindPerson(r.item.draft, personId);
		} else if (r.op?.kind === "record_touch") {
			const { takeover: _, ...op } = r.op;
			r.op = { ...op, personId };
		} else throw new DomainError("只能更换尚未登记的联系人");
	}
}

export function editRows(
	previous: CopilotStoredProposal,
	changes: DraftEdit[],
) {
	if (previous.committed || previous.committedOps) throw staleDraft();
	const rows = proposalRows(structuredClone(previous));
	const sources = { ...previous.sources };
	let nextRow = previous.nextRow ?? 1;
	const seen = new Set<string>();
	const selected = new Map<string, string>();
	for (const edit of changes) {
		if (!("key" in edit)) {
			const key = `r${nextRow++}`;
			if (edit.source) sources[key] = edit.source;
			const base = { key, preview: undefined, done: undefined };
			rows.push(
				"item" in edit
					? { ...base, item: edit.item, op: undefined }
					: { ...base, op: edit.op, item: undefined },
			);
			continue;
		}
		const i = rows.findIndex((r) => r.key === edit.key);
		const row = rows[i];
		if (!row || row.done || seen.has(edit.key)) throw staleDraft();
		seen.add(edit.key);
		if ("remove" in edit) {
			rows.splice(i, 1);
			continue;
		}
		if ("op" in edit) {
			if (!row.op || !sameTarget(row.op, edit.op)) throw staleDraft();
			replaceOperation(row, edit.op);
			continue;
		}
		if (edit.personId) {
			const group = row.item?.groupKey;
			if (group) {
				if (selected.has(group) && selected.get(group) !== edit.personId)
					throw new DomainError("同一处提到的人不能选成两位");
				selected.set(group, edit.personId);
			}
			changePerson(row, edit.personId, rows);
		}
		if (
			("set" in edit && edit.set && Object.keys(edit.set).length) ||
			("clear" in edit && edit.clear?.length)
		) {
			if (row.op) replaceOperation(row, applyUpdate(row.op, edit));
			else if (row.item) {
				const { draft } = row.item;
				const parsed = AMBIGUOUS_DRAFT[draft.kind].safeParse(
					applyUpdate(draft, edit),
				);
				if (!parsed.success)
					throw new DomainError("修改后的内容不完整或有冲突，请核对日期和备注");
				row.item.draft = parsed.data;
			}
		} else if (!edit.personId)
			throw new DomainError("请说明要修改或清空的内容");
	}
	if (rows.length > WORKSPACE_OPS_MAX)
		throw new DomainError(`单次最多整理 ${WORKSPACE_OPS_MAX} 项操作`);
	return proposalFromRows({ ...previous, sources, nextRow }, rows);
}

export async function planDraft(
	actor: Actor,
	channel: "ui" | "copilot",
	draft: CopilotStoredProposal,
) {
	const rows = proposalRows(draft);
	const planned = rows.filter(
		(row) => row.op && !row.done && !obsoleteRevision(row.op),
	);
	if (!planned.length) return draft;
	const plan = await planCommands(
		actor,
		channel,
		planned.map((r) => r.op),
	);
	for (const [i, row] of planned.entries()) row.preview = plan.items[i];
	const next = proposalFromRows(draft, rows);
	if (
		!draft.completed?.length &&
		!draft.ambiguous.some((item) => item.selectedPersonId)
	)
		next.digest = plan.digest;
	return next;
}

/** 编辑只替换本次读到的行。权限裁剪掉的行及其回执保留在原私有会话内。 */
export function mergeDraft(
	previous: CopilotStoredProposal,
	{ revision, keys }: CopilotResume,
	draft: CopilotStoredProposal,
) {
	if (
		previous.committed ||
		previous.committedOps ||
		revision !== (previous.revision ?? 0)
	)
		throw staleDraft();
	const visible = new Set(keys);
	const hidden = proposalRows(previous).filter((r) => !visible.has(r.key));
	const updated = proposalRows(draft);
	if (
		hidden.some((r) => updated.some((n) => n.key === r.key)) ||
		hidden.length + updated.length > WORKSPACE_OPS_MAX
	)
		throw staleDraft();
	const rows = [...updated, ...hidden];
	if (!rows.length) return null;
	const merged = proposalFromRows(
		{
			...draft,
			revision: revision + 1,
			completed: previous.completed,
			sources: { ...previous.sources, ...draft.sources },
		},
		rows,
	);
	if (merged.completed?.length === rows.length) {
		const { completed, ...rest } = merged;
		return { ...rest, ...finishedProposal(completed) };
	}
	return merged;
}

export function finishedProposal(
	completed: NonNullable<CopilotStoredProposal["completed"]>,
) {
	const applied = completed.filter(
		(c) => c.receipt.status === "applied",
	).length;
	return {
		committedOps: completed.map((c) => c.op),
		committed: { applied, skipped: completed.length - applied, failed: 0 },
		receipts: completed.map((c, index) => ({ ...c.receipt, index })),
	};
}
