import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import { roleLine } from "#/kernel/person-status";
import {
	COMMAND_LABEL,
	COPILOT_CANDIDATES_MAX,
	type CopilotRef,
	type CopilotStoredMessage,
	type CopilotStoredProposal,
	obsoleteRevision,
	proposalPerson,
	proposalRows,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { personCard, personTouch, sourcingList } from "#/platform/db/schema";
import { type DbExecutor, withCorpusSnapshot } from "#/platform/db/snapshot";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import { referencedPeople } from "../executor";
import { proposalFromRows } from "./proposals";

type People = Map<string, { name: string; role: string }>;

async function visiblePeopleIn(
	store: DbExecutor,
	ids: readonly string[],
): Promise<People> {
	if (!ids.length) return new Map();
	const p = personCard;
	const rows = await store
		.select({
			id: p.personId,
			name: p.name,
			talentType: p.talentType,
			curDept: p.curDept,
			curTitle: p.curTitle,
			curLevel: p.curLevel,
			recentCompany: p.recentCompany,
			recentTitle: p.recentTitle,
		})
		.from(p)
		.where(sql`${p.personId} = any(${sql.param([...new Set(ids)])}::text[])`);
	return new Map(
		rows.map((row) => [row.id, { name: row.name, role: roleLine(row) }]),
	);
}

export async function visiblePeople(
	actor: Actor,
	ids: readonly string[],
): Promise<People> {
	assertModuleEnabled("copilot");
	if (!ids.length) return new Map();
	return withCorpusSnapshot({ account: actor.id }, (store) =>
		visiblePeopleIn(store, ids),
	);
}

export function operationTargets(operations: readonly WorkspaceOp[]) {
	const lists = new Set<string>();
	const touches = new Set<number>();
	for (const op of operations) {
		if ("listId" in op) lists.add(op.listId);
		if ("touchId" in op) touches.add(op.touchId);
	}
	return { people: referencedPeople(operations), lists, touches };
}

function proposalTargets(proposal: CopilotStoredProposal) {
	const targets = operationTargets([
		...proposal.operations,
		...(proposal.committedOps ?? []),
		...(proposal.completed ?? []).map((entry) => entry.op),
	]);
	for (const { candidates, draft, selectedPersonId } of proposal.ambiguous) {
		if (selectedPersonId) targets.people.add(selectedPersonId);
		for (const candidate of candidates) targets.people.add(candidate.personId);
		if ("listId" in draft) targets.lists.add(draft.listId);
	}
	for (const receipt of [
		...(proposal.receipts ?? []),
		...(proposal.completed ?? []).map((it) => it.receipt),
	])
		if (receipt.listId) targets.lists.add(receipt.listId);
	return targets;
}

function visibleProposal(
	proposal: CopilotStoredProposal,
	people: People,
	hiddenLists: Set<string>,
	hidden: (target: ReturnType<typeof operationTargets>) => boolean,
	restricted: boolean,
): CopilotStoredProposal | null {
	// 已办的回执按提交顺序记录，与最初草稿的排列及候选集无关。
	if (proposal.committed || proposal.committedOps) {
		if (!restricted) return proposal;
		const operations: WorkspaceOp[] = [];
		const receipts = [];
		for (const [i, op] of (
			proposal.committedOps ?? proposal.operations
		).entries()) {
			const receipt = proposal.receipts?.[i];
			if (
				hidden(operationTargets([op])) ||
				(receipt?.listId && hiddenLists.has(receipt.listId))
			)
				continue;
			if (receipt) receipts.push({ ...receipt, index: operations.length });
			operations.push(op);
		}
		if (!operations.length) return null;
		return {
			originId: proposal.originId,
			operations,
			previews: [],
			digest: null,
			ambiguous: [],
			committedOps: operations,
			receipts,
			committed:
				receipts.length === operations.length
					? {
							applied: receipts.filter((r) => r.status === "applied").length,
							skipped: receipts.filter((r) => r.status === "skipped").length,
							failed: receipts.filter((r) => r.status === "failed").length,
						}
					: undefined,
		};
	}
	const rows = proposalRows(proposal).filter(({ op, item, done }) => {
		if (op && hidden(operationTargets([op]))) return false;
		if (done?.receipt.listId && hiddenLists.has(done.receipt.listId))
			return false;
		return (
			!item || !("listId" in item.draft && hiddenLists.has(item.draft.listId))
		);
	});
	let changed = restricted;
	for (const row of rows) {
		const selected = row.op && proposalPerson(row.op);
		const person = selected ? people.get(selected) : undefined;
		if (!row.item) {
			const obsolete = !row.done && obsoleteRevision(row.op);
			if (!obsolete && !restricted) continue;
			changed = true;
			// 原预检可能受已隐藏的前序操作影响，按当前选择重新预检后再确认。
			const blocked = obsolete || row.preview?.status === "blocked";
			row.preview = {
				index: 0,
				kind: row.op.kind,
				target: person?.name ?? COMMAND_LABEL[row.op.kind],
				diff: [],
				status: blocked ? "blocked" : (row.preview?.status ?? "ready"),
				...(blocked
					? {
							reason: obsolete
								? "请重新说明要修改的内容，原记录不会改变"
								: "这项暂时不能执行",
						}
					: { warning: "确认前请重新核对本次改动" }),
			};
			continue;
		}
		if (
			!restricted &&
			(!selected || row.item.candidates.some((c) => c.personId === selected))
		)
			continue;
		changed = true;
		const candidates = row.item.candidates.flatMap((candidate) => {
			const current = people.get(candidate.personId);
			return current
				? [
						{
							personId: candidate.personId,
							name: current.name,
							role: current.role.slice(0, 200),
						},
					]
				: [];
		});
		if (
			selected &&
			person &&
			!candidates.some((c) => c.personId === selected)
		) {
			candidates.unshift({
				personId: selected,
				name: person.name,
				role: person.role.slice(0, 200),
			});
			candidates.splice(COPILOT_CANDIDATES_MAX);
		}
		if (restricted) row.preview = undefined;
		row.item = {
			...row.item,
			selectedPersonId: selected,
			candidates,
			...(restricted && {
				reason: "请核对人选",
				truncated: true,
			}),
		};
	}
	if (!changed) return proposal;
	return rows.length ? proposalFromRows(proposal, rows) : null;
}

/** 引用按当前可见的姓名重排，不能把历史快照里的姓名与编号原样交回页面。 */
export function renderReferences<
	T extends { text: string; refs?: CopilotRef[] },
>(message: T, people: People): T {
	if (!message.refs?.length) return message;
	const refs: CopilotRef[] = [];
	let text = "";
	let cursor = 0;
	for (const { start, end, personId } of message.refs) {
		if (
			!Number.isInteger(start) ||
			!Number.isInteger(end) ||
			start < cursor ||
			start >= end ||
			end > message.text.length
		)
			throw new DomainError("这条回复中的人员信息无法显示");
		text += message.text.slice(cursor, start);
		const name = people.get(personId)?.name;
		if (name)
			refs.push({
				start: text.length,
				end: text.length + name.length,
				personId,
			});
		text += name || "（人员不可见）";
		cursor = end;
	}
	const visible = { ...message, text: text + message.text.slice(cursor) };
	if (refs.length) visible.refs = refs;
	else delete visible.refs;
	return visible;
}

export async function visibleMessages(
	store: DbExecutor,
	messages: CopilotStoredMessage[],
) {
	const targets = messages.map(
		(m) => m.proposal && proposalTargets(m.proposal),
	);
	const ids = messages.flatMap((m) => m.refs?.map((ref) => ref.personId) ?? []);
	const missingLists = new Set<string>();
	const missingTouches = new Set<number>();
	for (const target of targets) {
		if (!target) continue;
		ids.push(...target.people);
		for (const id of target.lists) missingLists.add(id);
		for (const id of target.touches) missingTouches.add(id);
	}
	const people = await visiblePeopleIn(store, ids);
	if (missingLists.size)
		for (const { id } of await store
			.select({ id: sourcingList.id })
			.from(sourcingList)
			.where(
				sql`${sourcingList.id} = any(${sql.param([...missingLists])}::text[])`,
			))
			missingLists.delete(id);
	if (missingTouches.size)
		for (const { id } of await store
			.select({ id: personTouch.id })
			.from(personTouch)
			.where(
				sql`${personTouch.id} = any(${sql.param([...missingTouches])}::bigint[])`,
			))
			missingTouches.delete(id);

	const hidden = (target: ReturnType<typeof operationTargets>) =>
		[...target.people].some((id) => !people.has(id)) ||
		[...target.lists].some((id) => missingLists.has(id)) ||
		[...target.touches].some((id) => missingTouches.has(id));
	return messages.map((message, i) => {
		const visible = renderReferences(message, people);
		const target = targets[i];
		if (message.proposal && target) {
			const restricted = hidden(target);
			return {
				...visible,
				proposal: visibleProposal(
					message.proposal,
					people,
					missingLists,
					hidden,
					restricted,
				),
				...(restricted && { text: `${visible.text}\n部分资料已不可见。` }),
			};
		}
		return visible;
	});
}
