import { useRef, useState } from "react";
import type { Quote } from "#/components/source-quote";
import { Button } from "#/components/ui/button";
import { Text } from "#/components/ui/text";
import {
	COMMAND_LABEL,
	type CommitOutcome,
	type CopilotBatch,
	type CopilotDraftChange,
	type CopilotStoredProposal,
	type OperationPlan,
	type OperationPreviewItem,
	proposalPerson,
	proposalRows,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	AmbiguousItem,
	type CandidateLookup,
	completed,
	included,
	type PendingPick,
	type ProposalEntry,
	ProposalItem,
} from "./copilot-proposal-item";

export type ProposalActions = {
	lookup?: CandidateLookup;
	edit: (change: CopilotDraftChange) => Promise<void>;
	preview: (operations: WorkspaceOp[]) => Promise<OperationPlan>;
	commit: (
		operations: WorkspaceOp[],
		digest: string,
		batch: CopilotBatch,
	) => Promise<CommitOutcome>;
	refresh: () => void;
};

const PREVIEW_FAILED = "没能更新这一项，请稍后再试";
const CHANGED = "数据刚有变化，已更新为最新情况，看过后再点一次";

/** digest 是当前会执行的整批操作的预检指纹；null 表示这一批还没有整批预检过。 */
type Draft = { entries: ProposalEntry[]; digest: string | null };

function sameValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b))
		return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
	const ra = a as Record<string, unknown>;
	const rb = b as Record<string, unknown>;
	const ka = Object.keys(ra).filter((k) => ra[k] !== undefined);
	const kb = Object.keys(rb).filter((k) => rb[k] !== undefined);
	return (
		ka.length === kb.length &&
		ka.every((k) => Object.hasOwn(rb, k) && sameValue(ra[k], rb[k]))
	);
}

function firstDraft(
	proposal: CopilotStoredProposal,
	prior?: ProposalEntry[],
): Draft {
	const previous = new Map(prior?.map((e) => [e.key, e]));
	const entries = proposalRows(proposal).flatMap(
		({ key, op, preview, item, done }) => {
			if (!op) return [];
			const actual = done?.op ?? op;
			const candidate = item?.candidates.find(
				(c) => c.personId === proposalPerson(actual),
			);
			const display = preview ?? {
				diff: [],
				index: 0,
				kind: actual.kind,
				status: "ready" as const,
				target: [candidate?.name, candidate?.role].filter(Boolean).join(" · "),
				warning: done ? undefined : "沿用已确认的人选，勾选后查看详情",
			};
			const old = previous.get(key);
			const samePerson =
				old && proposalPerson(old.op) === proposalPerson(actual);
			const sameOp =
				samePerson && old.op.kind === actual.kind && sameValue(old.op, actual);
			return [
				{
					key,
					op: actual,
					preview: done
						? { ...display, diff: [], warning: undefined }
						: display,
					selected:
						old?.selected ??
						(Boolean(preview) &&
							(Boolean(prior) || !proposal.completed?.length)),
					confirmed: Boolean(
						old?.confirmed &&
							samePerson &&
							old.preview.warning === display.warning,
					),
					receipt:
						done?.receipt ??
						(sameOp && old?.receipt?.status === "failed"
							? old.receipt
							: undefined),
				},
			];
		},
	);
	return {
		digest: entries.every(included) ? proposal.digest : null,
		entries,
	};
}

/** 说明变了就不是用户确认过的那句话了，要重新勾选。 */
function withPreviews(
	entries: ProposalEntry[],
	batch: ProposalEntry[],
	items: OperationPreviewItem[],
) {
	const latest = new Map(batch.map((it, i) => [it.key, items[i]]));
	return entries.map((it): ProposalEntry => {
		const preview = latest.get(it.key);
		if (!preview) return it;
		const confirmed = it.confirmed && preview.warning === it.preview.warning;
		return { ...it, confirmed, receipt: undefined, preview };
	});
}

const shown = (entries: ProposalEntry[]) =>
	JSON.stringify(
		entries
			.filter(included)
			.map(({ key, preview: { index: _, ...preview } }) => [key, preview]),
	);

function sourceOf(
	proposal: CopilotStoredProposal,
	key: string,
	read?: (id: number) => string | undefined,
): Quote | undefined {
	const ref = proposal.sources?.[key];
	if (!read || !ref) return;
	const { messageId, start, end } = ref;
	const text = read(messageId);
	if (!text || start < 0 || start >= end || end > text.length) return;
	return {
		text,
		focus: start === 0 && end === text.length ? undefined : { start, end },
	};
}

export function CopilotProposalCard({
	proposal,
	actions,
	sourceText,
	disabled = false,
}: {
	disabled?: boolean;
	sourceText?: (id: number) => string | undefined;
	proposal: CopilotStoredProposal;
	actions: ProposalActions;
}) {
	const [view, setView] = useState(() => ({
		proposal,
		draft: firstDraft(proposal),
	}));
	const { draft } = view;
	const setDraft = (draft: Draft) => setView({ proposal, draft });
	const [failure, setFailure] = useState<{ key: string; message: string }>();
	const [picking, setPicking] = useState<string>();
	const [editing, setEditing] = useState<string>();
	const [planning, setPlanning] = useState(false);
	const [committing, setCommitting] = useState(false);
	const retry = useRef<{ digest: string; batch: CopilotBatch } | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const rows = proposalRows(proposal);
	const groups = new Map<string, PendingPick[]>();
	const groupByKey = new Map<string, PendingPick[]>();
	for (const { key, item } of rows) {
		if (!item) continue;
		const id = item.groupKey ? `group:${item.groupKey}` : key;
		const group = groups.get(id) ?? [];
		group.push({ key, item });
		groups.set(id, group);
		groupByKey.set(key, group);
	}
	const byKey = new Map(draft.entries.map((entry) => [entry.key, entry]));
	if (view.proposal !== proposal) {
		setDraft(firstDraft(proposal, draft.entries));
		setEditing(undefined);
		setPicking(undefined);
		setFailure(undefined);
		setProblem(null);
	}
	const pendingCount = rows.length - draft.entries.length;
	const finished = draft.entries.filter(completed).length;
	const done = finished === rows.length;
	const locked = disabled || planning || committing;
	const busy = locked || editing !== undefined || picking !== undefined;
	const chosen = draft.entries.filter(included);

	// 预检后有项不再能执行，就去掉它们再取一次，让指纹始终对应将执行的那一批。
	async function plan(entries: ProposalEntry[], check?: string) {
		let current = entries;
		let batch = current.filter((it) => included(it) || it.key === check);
		while (batch.length) {
			const { items, digest } = await actions.preview(batch.map((it) => it.op));
			current = withPreviews(current, batch, items);
			const next = current.filter(included);
			if (next.length === batch.length) return { digest, entries: current };
			batch = next;
		}
		return { digest: null, entries: current };
	}

	async function save(change: CopilotDraftChange) {
		setPlanning(true);
		setFailure(undefined);
		setProblem(null);
		try {
			await actions.edit(change);
		} catch (error) {
			setFailure({
				key: change.key,
				message:
					error instanceof Error && error.message
						? error.message
						: PREVIEW_FAILED,
			});
		} finally {
			setPlanning(false);
		}
	}

	const patched = (key: string, change: Partial<ProposalEntry>) =>
		draft.entries.map((it) => (it.key === key ? { ...it, ...change } : it));

	/** 改选没能取到预检时先记下选择，点「确认执行」时再取。 */
	async function reselect(entries: ProposalEntry[], check?: string) {
		setDraft({ digest: null, entries });
		setPlanning(true);
		setProblem(null);
		setFailure(undefined);
		try {
			setDraft(await plan(entries, check));
		} catch {
			if (check) setFailure({ key: check, message: PREVIEW_FAILED });
		} finally {
			setPlanning(false);
		}
	}

	const choose = (key: string, change: Partial<ProposalEntry>) =>
		reselect(patched(key, change));

	// 全选只管不用另行确认就能执行的项；要先确认接管的仍须逐项勾。
	const ready = draft.entries.filter(
		(it) => !completed(it) && it.preview.status === "ready",
	);
	const allSelected = ready.length > 0 && ready.every((it) => it.selected);
	const selectAll = (selected: boolean) =>
		reselect(
			draft.entries.map((it) =>
				ready.includes(it) ? { ...it, selected } : it,
			),
		);

	function canRepick(entry: ProposalEntry) {
		if (completed(entry)) return false;
		const group = groupByKey.get(entry.key);
		if (!group)
			return entry.op.kind === "record_touch" && Boolean(actions.lookup);
		return (
			group[0]?.key === entry.key &&
			group.every(({ key }) => {
				const other = byKey.get(key);
				return !other || !completed(other);
			})
		);
	}

	async function commit() {
		setCommitting(true);
		setProblem(null);
		try {
			let current = draft;
			if (!current.digest) {
				current = await plan(draft.entries);
				setDraft(current);
				if (shown(current.entries) !== shown(draft.entries))
					return setProblem(CHANGED);
			}
			const { digest, entries } = current;
			const batch = entries.filter(included);
			if (!digest) return;
			const keys = batch.map((it) => it.key);
			if (
				retry.current?.digest !== digest ||
				retry.current.batch.keys.join() !== keys.join()
			) {
				retry.current = { digest, batch: { id: crypto.randomUUID(), keys } };
			}
			const outcome = await actions.commit(
				batch.map((it) => it.op),
				digest,
				retry.current.batch,
			);
			retry.current = null;
			if (outcome.status !== "committed") {
				const latest = withPreviews(entries, batch, outcome.plan.items);
				setDraft({
					digest:
						latest.filter(included).length === batch.length
							? outcome.plan.digest
							: null,
					entries: latest,
				});
				return setProblem(CHANGED);
			}
			const receipts = new Map(
				outcome.result.receipts.map((r) => [batch[r.index]?.key, r]),
			);
			setDraft({
				digest: null,
				entries: entries.map((it) => {
					const receipt = receipts.get(it.key);
					return receipt
						? { ...it, receipt, selected: false, confirmed: false }
						: it;
				}),
			});
			actions.refresh();
		} catch (error) {
			setProblem(
				error instanceof Error && error.message
					? error.message
					: "没能执行，请稍后再试",
			);
		} finally {
			setCommitting(false);
		}
	}

	if (proposal.committed || proposal.committedOps) {
		const result = proposal.committed;
		return (
			<section
				aria-label="操作结果"
				className="flex flex-col gap-2 rounded-lg border border-border-secondary bg-fill-quaternary p-3"
			>
				<Text size="sm" weight="medium">
					{result
						? `已执行 ${result.applied} 项 · 跳过 ${result.skipped} 项 · 失败 ${result.failed} 项`
						: "操作已提交，请稍后查看结果"}
				</Text>
				{proposal.receipts?.length ? (
					<div className="flex flex-col gap-1 border-border-secondary border-t pt-2">
						{proposal.receipts.map((receipt) => (
							<Text key={receipt.index} size="xs" type="secondary">
								{COMMAND_LABEL[receipt.kind]} · {receipt.message}
							</Text>
						))}
					</div>
				) : null}
			</section>
		);
	}
	return (
		<section
			aria-label={done ? "操作结果" : "待确认的操作"}
			className="flex flex-col overflow-hidden rounded-lg border border-border-secondary bg-container shadow-(--elevation-sm)"
		>
			<div className="flex min-h-10 items-center justify-between gap-2 border-border-secondary border-b bg-fill-quaternary px-3 py-1.5">
				<div className="flex items-center gap-2">
					<Text size="sm" weight="medium">
						{done ? "操作结果" : "待确认的操作"}
					</Text>
					<Text size="xs" type="tertiary">
						{finished > 0 && !done
							? `已处理 ${finished} 项 · 待处理 ${rows.length - finished} 项`
							: `共 ${rows.length} 项`}
					</Text>
				</div>
				{!done && ready.length > 1 && (
					<Button
						disabled={busy}
						onClick={() => selectAll(!allSelected)}
						size="small"
						type="text"
					>
						{allSelected ? "取消全选" : "全选可执行"}
					</Button>
				)}
			</div>
			<div className="flex max-h-80 flex-col gap-3 overflow-y-auto p-3">
				{!done && proposal.privateOmitted && (
					<Text size="xs" type="secondary">
						已省略部分个人信息。需要保留联系方式时，请从原话中选取。
					</Text>
				)}
				<ul className="flex flex-col gap-3">
					{rows.map(({ key }) => {
						const source = sourceOf(proposal, key, sourceText);
						const it = byKey.get(key);
						const error = failure?.key === key ? failure.message : undefined;
						if (it && picking !== key)
							return (
								<ProposalItem
									source={source}
									disabled={
										locked ||
										picking !== undefined ||
										(editing !== undefined && editing !== key)
									}
									editing={editing === key}
									onEdit={(active) => setEditing(active ? key : undefined)}
									item={it}
									error={error}
									key={key}
									onConfirm={(confirmed) =>
										choose(key, { confirmed, selected: true })
									}
									onRevise={(op) => save({ key, op })}
									onRetry={() => reselect(draft.entries, key)}
									onRepick={canRepick(it) ? () => setPicking(key) : undefined}
									onRemove={() => save({ key, remove: true })}
									onSelect={(selected) => choose(key, { selected })}
								/>
							);
						const group = groupByKey.get(key);
						if (!it && group?.[0]?.key !== key) return null;
						return (
							<AmbiguousItem
								source={source}
								lookup={actions.lookup}
								disabled={it ? locked : busy}
								group={group ?? []}
								replacing={it}
								onCancel={() => {
									setPicking(undefined);
									setFailure(undefined);
								}}
								onRemove={(key) => save({ key, remove: true })}
								error={
									group?.some((row) => row.key === failure?.key)
										? failure?.message
										: error
								}
								key={key}
								onPick={(personId) => save({ key, personId })}
							/>
						);
					})}
				</ul>
				{problem && (
					<Text as="p" className="text-error" size="sm">
						{problem}
					</Text>
				)}
			</div>
			{!done && draft.entries.length > finished && (
				<div className="flex flex-wrap items-center justify-end gap-2.5 border-border-secondary border-t bg-fill-quaternary px-3 py-2.5">
					{pendingCount > 0 && (
						<Text className="me-auto" size="xs" type="secondary">
							另有 {pendingCount} 项未选定人员，本次不执行
						</Text>
					)}
					<Button
						disabled={chosen.length === 0 || busy}
						loading={committing}
						onClick={() => void commit()}
						size="small"
						type="primary"
					>
						确认执行（{chosen.length} 项）
					</Button>
				</div>
			)}
		</section>
	);
}
