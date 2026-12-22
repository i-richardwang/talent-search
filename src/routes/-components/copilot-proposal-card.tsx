import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Text } from "#/components/ui/text";
import {
	COMMAND_LABEL,
	type CommitOutcome,
	type CommitReceipt,
	type CopilotStoredProposal,
	type OperationPlan,
	type OperationPreviewItem,
	resolveAmbiguous,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	AmbiguousItem,
	included,
	type PendingPick,
	type ProposalEntry,
	ProposalItem,
} from "./copilot-proposal-item";

export type ProposalActions = {
	preview: (operations: WorkspaceOp[]) => Promise<OperationPlan>;
	commit: (operations: WorkspaceOp[], digest: string) => Promise<CommitOutcome>;
	refresh: () => void;
};

const PREVIEW_FAILED = "没能更新这一项，请稍后再试";
const CHANGED = "数据刚有变化，已更新为最新情况，看过后再点一次";

/** digest 是当前会执行的整批操作的预检指纹；null 表示这一批还没有整批预检过。 */
type Draft = { entries: ProposalEntry[]; digest: string | null };

function entryOf(
	key: string,
	op: WorkspaceOp,
	preview: OperationPreviewItem,
): ProposalEntry {
	return { confirmed: false, key, op, preview, selected: true };
}

function firstDraft(proposal: CopilotStoredProposal): Draft {
	const entries = proposal.operations.flatMap((op, i) => {
		const preview = proposal.previews[i];
		return preview ? [entryOf(`op-${i}`, op, preview)] : [];
	});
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
		return { ...it, confirmed, error: undefined, preview };
	});
}

const shown = (entries: ProposalEntry[]) =>
	JSON.stringify(
		entries
			.filter(included)
			.map(({ key, preview: { index: _, ...preview } }) => [key, preview]),
	);

export function CopilotProposalCard({
	proposal,
	actions,
}: {
	proposal: CopilotStoredProposal;
	actions: ProposalActions;
}) {
	const [draft, setDraft] = useState(() => firstDraft(proposal));
	const [pending, setPending] = useState<PendingPick[]>(() =>
		proposal.ambiguous.map((item, i) => ({ item, key: `pick-${i}` })),
	);
	const [planning, setPlanning] = useState(false);
	const [committing, setCommitting] = useState(false);
	const [receipts, setReceipts] = useState<Map<string, CommitReceipt> | null>(
		null,
	);
	const [problem, setProblem] = useState<string | null>(null);
	const done = receipts !== null;
	const busy = planning || committing;
	const chosen = draft.entries.filter(included);

	/**
	 * 对会执行的整批操作取一份预检；changed 是刚改过的那一项，不管选没选都要更新它。
	 * 预检之后有项不再能执行，就去掉它们再取一次，直到这份指纹对应的正是会执行的那一批。
	 */
	async function plan(entries: ProposalEntry[], changed?: string) {
		let current = entries;
		let batch = current.filter((it) => included(it) || it.key === changed);
		while (batch.length) {
			const { items, digest } = await actions.preview(batch.map((it) => it.op));
			current = withPreviews(current, batch, items);
			const next = current.filter(included);
			if (next.length === batch.length) return { digest, entries: current };
			batch = next;
		}
		return { digest: null, entries: current };
	}

	async function update(change: () => Promise<Draft>, failed: () => void) {
		setPlanning(true);
		setProblem(null);
		try {
			setDraft(await change());
		} catch {
			failed();
		} finally {
			setPlanning(false);
		}
	}

	const patched = (key: string, change: Partial<ProposalEntry>) =>
		draft.entries.map((it) => (it.key === key ? { ...it, ...change } : it));

	/** 改选没能取到预检时先记下选择，点「确认执行」时再取。 */
	function choose(key: string, change: Partial<ProposalEntry>) {
		const entries = patched(key, change);
		setDraft({ digest: null, entries });
		void update(
			() => plan(entries),
			() => {},
		);
	}

	function revise(key: string, op: WorkspaceOp) {
		void update(
			() => plan(patched(key, { op }), key),
			() =>
				setDraft({
					...draft,
					entries: patched(key, { error: PREVIEW_FAILED }),
				}),
		);
	}

	function pick({ item, key }: PendingPick, personId: string) {
		const op = resolveAmbiguous(item, personId);
		const added = entryOf(key, op, {
			diff: [],
			index: 0,
			kind: op.kind,
			status: "blocked",
			target: "",
		});
		void update(
			async () => {
				const next = await plan([...draft.entries, added], key);
				setPending((list) => list.filter((p) => p.key !== key));
				return next;
			},
			() =>
				setPending((list) =>
					list.map((p) =>
						p.key === key ? { ...p, error: PREVIEW_FAILED } : p,
					),
				),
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
			const outcome = await actions.commit(
				batch.map((it) => it.op),
				digest,
			);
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
			setReceipts(
				new Map(
					outcome.result.receipts.flatMap((r) => {
						const it = batch[r.index];
						return it ? [[it.key, r] as const] : [];
					}),
				),
			);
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
				className="flex flex-col gap-2 rounded-lg border border-border-secondary p-3"
			>
				<Text weight="medium">
					{result
						? `已执行 ${result.applied} 项 · 跳过 ${result.skipped} 项 · 失败 ${result.failed} 项`
						: "操作已提交，请稍后查看结果"}
				</Text>
				{proposal.receipts?.map((receipt) => (
					<Text key={receipt.index} size="sm" type="secondary">
						{COMMAND_LABEL[receipt.kind]} · {receipt.message}
					</Text>
				))}
			</section>
		);
	}
	return (
		<section
			aria-label="待确认的操作"
			className="flex flex-col gap-3 rounded-lg border border-border bg-container p-3"
		>
			{draft.entries.length > 0 && (
				<ul className="flex flex-col gap-3">
					{draft.entries.map((it) => (
						<ProposalItem
							disabled={busy}
							done={done}
							item={it}
							key={it.key}
							onConfirm={(confirmed) =>
								choose(it.key, { confirmed, selected: true })
							}
							onRevise={(op) => revise(it.key, op)}
							onSelect={(selected) => choose(it.key, { selected })}
							receipt={receipts?.get(it.key)}
						/>
					))}
				</ul>
			)}
			{!done &&
				pending.map((entry) => (
					<AmbiguousItem
						disabled={busy}
						entry={entry}
						key={entry.key}
						onPick={(personId) => pick(entry, personId)}
					/>
				))}
			{problem && (
				<Text as="p" className="text-error" size="sm">
					{problem}
				</Text>
			)}
			{!done && draft.entries.length > 0 && (
				<div className="flex flex-wrap items-center justify-end gap-3">
					{pending.length > 0 && (
						<Text size="sm" type="secondary">
							另有 {pending.length} 项未选定人员，本次不执行
						</Text>
					)}
					<Button
						disabled={chosen.length === 0 || planning}
						loading={committing}
						onClick={() => void commit()}
						type="primary"
					>
						确认执行（{chosen.length} 项）
					</Button>
				</div>
			)}
		</section>
	);
}
