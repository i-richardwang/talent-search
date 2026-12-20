import { useState } from "react";
import { Button } from "#/components/ui/button";
import { Text } from "#/components/ui/text";
import {
	COMMAND_LABEL,
	type CommitReceipt,
	type CommitResult,
	type CopilotStoredProposal,
	type OperationPreviewItem,
	resolveAmbiguous,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	AmbiguousItem,
	type PendingPick,
	type ProposalEntry,
	ProposalItem,
} from "./copilot-proposal-item";

export type ProposalActions = {
	preview: (operations: WorkspaceOp[]) => Promise<OperationPreviewItem[]>;
	commit: (operations: WorkspaceOp[]) => Promise<CommitResult>;
	refresh: () => void;
};

const PREVIEW_FAILED = "没能更新这一项，请稍后再试";

function entryOf(
	key: string,
	op: WorkspaceOp,
	preview: OperationPreviewItem,
): ProposalEntry {
	return {
		key,
		op,
		preview,
		checked: preview.status === "ready",
		guarded: preview.status === "needs_confirm",
		busy: false,
	};
}

export function CopilotProposalCard({
	proposal,
	actions,
	onCommitted,
}: {
	proposal: CopilotStoredProposal;
	actions: ProposalActions;
	onCommitted?: (operations: WorkspaceOp[], result: CommitResult) => void;
}) {
	const [items, setItems] = useState<ProposalEntry[]>(() =>
		proposal.operations.flatMap((op, i) => {
			const preview = proposal.previews[i];
			return preview ? [entryOf(`op-${i}`, op, preview)] : [];
		}),
	);
	const [pending, setPending] = useState<PendingPick[]>(() =>
		proposal.ambiguous.map((item, i) => ({
			key: `pick-${i}`,
			item,
			busy: false,
		})),
	);
	const [committing, setCommitting] = useState(false);
	const [receipts, setReceipts] = useState<Map<string, CommitReceipt> | null>(
		null,
	);
	const [commitError, setCommitError] = useState<string | null>(null);
	const done = receipts !== null;

	const patch = (key: string, change: Partial<ProposalEntry>) =>
		setItems((list) =>
			list.map((it) => (it.key === key ? { ...it, ...change } : it)),
		);

	async function revise(key: string, op: WorkspaceOp) {
		patch(key, { busy: true, error: undefined });
		try {
			const [preview] = await actions.preview([op]);
			if (!preview) throw new Error(PREVIEW_FAILED);
			setItems((list) =>
				list.map((it) =>
					it.key === key
						? {
								...entryOf(key, op, preview),
								guarded: it.guarded || preview.status === "needs_confirm",
							}
						: it,
				),
			);
		} catch {
			patch(key, { busy: false, error: PREVIEW_FAILED });
		}
	}

	async function pick(entry: PendingPick, personId: string) {
		const op = resolveAmbiguous(entry.item, personId);
		setPending((list) =>
			list.map((p) =>
				p.key === entry.key ? { ...p, busy: true, error: undefined } : p,
			),
		);
		try {
			const [preview] = await actions.preview([op]);
			if (!preview) throw new Error(PREVIEW_FAILED);
			setItems((list) => [...list, entryOf(entry.key, op, preview)]);
			setPending((list) => list.filter((p) => p.key !== entry.key));
		} catch {
			setPending((list) =>
				list.map((p) =>
					p.key === entry.key
						? { ...p, busy: false, error: PREVIEW_FAILED }
						: p,
				),
			);
		}
	}

	const chosen = items.filter(
		(it) => it.checked && it.preview.status === "ready" && !it.busy,
	);

	async function commit() {
		setCommitting(true);
		setCommitError(null);
		try {
			const operations = chosen.map((it) => it.op);
			const result = await actions.commit(operations);
			setReceipts(
				new Map(
					result.receipts.flatMap((r) => {
						const it = chosen[r.index];
						return it ? [[it.key, r] as const] : [];
					}),
				),
			);
			onCommitted?.(operations, result);
			actions.refresh();
		} catch (error) {
			setCommitError(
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
	const readyItems = items.filter((it) => it.preview.status === "ready");
	const allReadyChecked =
		readyItems.length > 0 && readyItems.every((it) => it.checked);
	const toggleAll = () => {
		const next = !allReadyChecked;
		setItems((list) =>
			list.map((it) =>
				it.preview.status === "ready" ? { ...it, checked: next } : it,
			),
		);
	};
	const totalCount = items.length + pending.length;
	return (
		<section
			aria-label="待确认的操作"
			className="flex flex-col overflow-hidden rounded-lg border border-border-secondary bg-container shadow-(--elevation-sm)"
		>
			<div className="flex items-center justify-between gap-2 border-border-secondary border-b bg-fill-quaternary px-3 py-2">
				<div className="flex items-center gap-2">
					<Text size="sm" weight="medium">
						{done ? "操作结果" : "待确认的操作"}
					</Text>
					<Text size="xs" type="tertiary">
						共 {totalCount} 项
					</Text>
				</div>
				{!done && readyItems.length > 1 && (
					<Button
						disabled={committing}
						onClick={toggleAll}
						size="small"
						type="text"
					>
						{allReadyChecked ? "取消全选" : "全选可执行"}
					</Button>
				)}
			</div>
			<div className="flex max-h-80 flex-col gap-3 overflow-y-auto p-3">
				{items.length > 0 && (
					<ul className="flex flex-col gap-3">
						{items.map((it) => (
							<ProposalItem
								committing={committing}
								done={done}
								item={it}
								key={it.key}
								onCheck={(checked) => patch(it.key, { checked })}
								onRevise={(op) => void revise(it.key, op)}
								receipt={receipts?.get(it.key)}
							/>
						))}
					</ul>
				)}
				{!done &&
					pending.map((entry) => (
						<AmbiguousItem
							disabled={committing}
							entry={entry}
							key={entry.key}
							onPick={(personId) => void pick(entry, personId)}
						/>
					))}
				{commitError && (
					<Text as="p" className="text-error" size="sm">
						{commitError}
					</Text>
				)}
			</div>
			{!done && items.length > 0 && (
				<div className="flex flex-wrap items-center justify-end gap-2.5 border-border-secondary border-t bg-fill-quaternary px-3 py-2.5">
					{pending.length > 0 && (
						<Text className="me-auto" size="xs" type="secondary">
							另有 {pending.length} 项未选定人员，本次不执行
						</Text>
					)}
					<Button
						disabled={chosen.length === 0}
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
