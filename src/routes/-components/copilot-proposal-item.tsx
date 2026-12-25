import { useEffect, useState } from "react";
import { type Quote, SourceQuote } from "#/components/source-quote";
import { TouchFields } from "#/components/touch-fields";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Form } from "#/components/ui/form";
import { Input, TextArea } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { Tag, type TagColor } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { STATUS_FIELD } from "#/kernel/person-status";
import {
	MEMBER_NOTE_MAX,
	MEMBER_STAGES,
	type MemberStage,
} from "#/kernel/sourcing-list";
import type { TouchChange } from "#/kernel/touch";
import {
	COMMAND_LABEL,
	type CommitReceipt,
	type CopilotAmbiguous,
	copilotReviseTouchOp,
	type OperationPreviewItem,
	recordTouchOp,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";

export type ProposalEntry = {
	key: string;
	op: WorkspaceOp;
	preview: OperationPreviewItem;
	selected: boolean;
	/** 用户勾选了「确认已沟通并接管」；只对需要先确认的项有意义。 */
	confirmed: boolean;
	receipt?: CommitReceipt;
};

export function completed(it: ProposalEntry) {
	return it.receipt !== undefined && it.receipt.status !== "failed";
}

/** 点「确认执行」时会不会带上这一项。 */
export function included(item: ProposalEntry) {
	const { preview, selected, confirmed } = item;
	return (
		!completed(item) &&
		selected &&
		(preview.status === "ready" ||
			(preview.status === "needs_confirm" && confirmed))
	);
}

export type PendingPick = {
	key: string;
	item: CopilotAmbiguous;
};

const RECEIPT: Record<
	CommitReceipt["status"],
	{ label: string; color: TagColor }
> = {
	applied: { label: "已生效", color: "success" },
	skipped: { label: "已跳过", color: "info" },
	failed: { label: "没有成功", color: "error" },
};

type TouchOp = Extract<WorkspaceOp, { kind: "record_touch" | "revise_touch" }>;
type MemberOp = Extract<WorkspaceOp, { kind: "list_upsert_member" }>;

function isTouchOp(op: WorkspaceOp): op is TouchOp {
	return op.kind === "record_touch" || op.kind === "revise_touch";
}

export function ProposalItem({
	item,
	disabled,
	editing,
	onEdit,
	onSelect,
	onConfirm,
	onRevise,
	onRemove,
	onRetry,
	error,
	onRepick,
	source,
}: {
	item: ProposalEntry;
	disabled: boolean;
	editing: boolean;
	onEdit: (active: boolean) => void;
	onSelect: (selected: boolean) => void;
	onConfirm: (confirmed: boolean) => void;
	onRevise: (op: WorkspaceOp) => void;
	onRemove: () => void;
	onRetry: () => void;
	error?: string;
	onRepick?: () => void;
	source?: Quote;
}) {
	const { op, preview, receipt } = item;
	const done = completed(item);
	const blocked = preview.status === "blocked";
	const guarded = preview.status === "needs_confirm";
	const locked = done || disabled;
	const editable =
		!done && !blocked && (isTouchOp(op) || op.kind === "list_upsert_member");
	const badge = receipt && RECEIPT[receipt.status];
	return (
		<li className="flex flex-col gap-2 border-border-secondary border-b pb-3 last:border-b-0 last:pb-0">
			<div className="flex items-start gap-2">
				<Checkbox
					aria-label={`执行：${preview.target}`}
					checked={done || included(item)}
					className="mt-0.5"
					disabled={
						locked || editing || blocked || (guarded && !item.confirmed)
					}
					onChange={onSelect}
				/>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-2">
						<Tag size="small">{COMMAND_LABEL[op.kind]}</Tag>
						<Text weight="medium">{preview.target}</Text>
						{badge && (
							<Tag color={badge.color} size="small">
								{badge.label}
							</Tag>
						)}
					</div>
					{preview.diff.length > 0 && (
						<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
							{preview.diff.map((d) => (
								<div className="contents" key={d.field}>
									<dt className="text-fg-tertiary">{d.field}</dt>
									<dd className="min-w-0 break-words">
										{d.before !== null && (
											<span className="text-fg-tertiary line-through">
												{d.before}
											</span>
										)}
										{d.before !== null && d.after !== null && " → "}
										{d.after ?? (d.before !== null ? "（清空）" : "")}
									</dd>
								</div>
							))}
						</dl>
					)}
					{source && !editing && (
						<SourceQuote
							target={preview.target}
							{...source}
							disabled={locked}
							notes={
								op.kind === "record_touch"
									? op.touch.notes
									: op.kind === "revise_touch"
										? op.touch.appendNotes
										: undefined
							}
							onChange={
								!editable
									? undefined
									: op.kind === "record_touch"
										? (notes) =>
												onRevise({ ...op, touch: { ...op.touch, notes } })
										: op.kind === "revise_touch" && op.touch.notes === undefined
											? (appendNotes) =>
													onRevise({
														...op,
														touch: { ...op.touch, appendNotes },
													})
											: undefined
							}
						/>
					)}
					{blocked && preview.reason && (
						<Text as="p" className="text-error" size="sm">
							{preview.reason}
						</Text>
					)}
					{preview.warning && !done && (
						<Text
							as="p"
							className={guarded ? "text-warning" : undefined}
							size="sm"
							type={guarded ? undefined : "secondary"}
						>
							{preview.warning}
						</Text>
					)}
					{guarded && !done && (
						<Checkbox
							checked={item.confirmed}
							disabled={locked || editing}
							onChange={onConfirm}
						>
							确认已沟通并接管
						</Checkbox>
					)}
					{receipt && receipt.status !== "applied" && (
						<Text
							as="p"
							className={receipt.status === "failed" ? "text-error" : undefined}
							size="sm"
							type={receipt.status === "failed" ? undefined : "secondary"}
						>
							{receipt.message}
						</Text>
					)}
					{error && (
						<Text as="p" className="text-error" size="sm">
							{error}
						</Text>
					)}
					{!done && !editing && (
						<div className="flex flex-wrap gap-2">
							{blocked && (
								<Button
									disabled={locked}
									onClick={onRetry}
									outdent="start"
									size="small"
									type="text"
								>
									重新检查
								</Button>
							)}
							{editable && (
								<Button
									disabled={locked}
									onClick={() => onEdit(true)}
									outdent="start"
									size="small"
									type="text"
								>
									修改
								</Button>
							)}
							{onRepick && (
								<Button
									disabled={locked}
									onClick={onRepick}
									size="small"
									type="text"
								>
									更换人选
								</Button>
							)}
							<Button
								disabled={locked}
								onClick={onRemove}
								size="small"
								type="text-secondary"
							>
								移出草稿
							</Button>
						</div>
					)}
					{editable && editing && isTouchOp(op) && (
						<TouchEditor
							disabled={locked}
							onCancel={() => onEdit(false)}
							onSave={onRevise}
							op={op}
						/>
					)}
					{editable && editing && op.kind === "list_upsert_member" && (
						<MemberEditor
							disabled={locked}
							onCancel={() => onEdit(false)}
							onSave={onRevise}
							op={op}
						/>
					)}
				</div>
			</div>
		</li>
	);
}

function TouchEditor({
	op,
	disabled,
	onSave,
	onCancel,
}: {
	op: TouchOp;
	disabled: boolean;
	onSave: (op: TouchOp) => void;
	onCancel: () => void;
}) {
	const [touch, setTouch] = useState<TouchChange>(op.touch);
	const [error, setError] = useState<string>();

	function save() {
		const command =
			op.kind === "record_touch" ? recordTouchOp : copilotReviseTouchOp;
		const parsed = command.safeParse({ ...op, touch });
		if (!parsed.success)
			return setError(parsed.error.issues[0]?.message ?? "请检查填写内容");
		onSave(parsed.data);
	}

	return (
		<div className="flex flex-col gap-3 rounded-md bg-fill-tertiary p-3">
			<TouchFields
				disabled={disabled}
				error={error}
				onChange={setTouch}
				revising={op.kind === "revise_touch"}
				value={touch}
			/>
			<div className="flex justify-end gap-2">
				<Button disabled={disabled} onClick={onCancel} size="small">
					取消
				</Button>
				<Button disabled={disabled} onClick={save} size="small" type="primary">
					保存
				</Button>
			</div>
		</div>
	);
}

function MemberEditor({
	op,
	disabled,
	onSave,
	onCancel,
}: {
	op: MemberOp;
	disabled: boolean;
	onSave: (op: MemberOp) => void;
	onCancel: () => void;
}) {
	const [stage, setStage] = useState<MemberStage | undefined>(op.stage);
	const [note, setNote] = useState(op.note ?? "");

	function save() {
		const nextNote = note.trim();
		onSave({
			...op,
			stage,
			note: nextNote === "" && op.note === undefined ? undefined : nextNote,
		});
	}

	return (
		<div className="flex flex-col gap-3 rounded-md bg-fill-tertiary p-3">
			<Form.Field label={STATUS_FIELD.stage} layout="vertical" name="stage">
				<RadioGroup
					aria-label={STATUS_FIELD.stage}
					className="flex flex-wrap gap-x-4 gap-y-2"
					disabled={disabled}
					onChange={(v) => setStage(MEMBER_STAGES.find((s) => s === v))}
					value={stage ?? ""}
				>
					{MEMBER_STAGES.map((s) => (
						<Radio key={s} value={s}>
							{s}
						</Radio>
					))}
				</RadioGroup>
			</Form.Field>
			<Form.Field label="清单备注" layout="vertical" name="note">
				<TextArea
					disabled={disabled}
					maxLength={MEMBER_NOTE_MAX}
					onChange={(e) => setNote(e.target.value)}
					rows={2}
					value={note}
				/>
			</Form.Field>
			<div className="flex justify-end gap-2">
				<Button disabled={disabled} onClick={onCancel} size="small">
					取消
				</Button>
				<Button disabled={disabled} onClick={save} size="small" type="primary">
					保存
				</Button>
			</div>
		</div>
	);
}

type Candidates = {
	people: CopilotAmbiguous["candidates"];
	total: number;
	hasMore: boolean;
};
export type CandidateLookup = (
	q: string,
	signal: AbortSignal,
) => Promise<Candidates>;

function useCandidates(q: string, lookup?: CandidateLookup) {
	const [result, setResult] = useState<{ q: string; data?: Candidates }>();
	useEffect(() => {
		if (!q || !lookup) return;
		const request = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const data = await lookup(q, request.signal);
				if (!request.signal.aborted) setResult({ q, data });
			} catch {
				if (!request.signal.aborted) setResult({ q });
			}
		}, 200);
		return () => {
			clearTimeout(timer);
			request.abort();
		};
	}, [q, lookup]);
	return result?.q === q ? result : undefined;
}

export function AmbiguousItem({
	group,
	replacing,
	onRemove,
	onCancel,
	error,
	disabled,
	onPick,
	lookup,
	source,
}: {
	lookup?: CandidateLookup;
	source?: Quote;
	group: PendingPick[];
	replacing?: ProposalEntry;
	onRemove: (key: string) => void;
	onCancel: () => void;
	error?: string;
	disabled: boolean;
	onPick: (personId: string) => void;
}) {
	const [query, setQuery] = useState("");
	const q = query.trim();
	const result = useCandidates(q, lookup);
	const item = group[0]?.item;
	if (!item && !replacing) return null;
	const candidates = q
		? (result?.data?.people ?? [])
		: (item?.candidates ?? []);
	const hint = q
		? !result
			? "正在查找…"
			: !result.data
				? "未能查找，请稍后再试"
				: result.data.total
					? `找到 ${result.data.total} 人${result.data.hasMore ? "，请补充更具体的线索" : ""}`
					: "没有找到，请换个关键词"
		: item?.truncated
			? "只列出部分人选，可继续查找"
			: "";
	return (
		<li className="flex flex-col gap-2 rounded-md bg-fill-tertiary p-3">
			{replacing ? (
				<div className="flex items-center justify-between gap-2">
					<Text size="sm">更换人选 · {replacing.preview.target}</Text>
					<Button
						size="small"
						type="text"
						disabled={disabled}
						onClick={onCancel}
					>
						取消
					</Button>
				</div>
			) : (
				<>
					{group.map(({ key, item }) => (
						<div key={key} className="flex items-center justify-between gap-2">
							<Tag color="warning" size="small">
								{COMMAND_LABEL[item.draft.kind]}
							</Tag>
							<Button
								size="small"
								type="text-secondary"
								disabled={disabled}
								onClick={() => onRemove(key)}
							>
								移出草稿
							</Button>
						</div>
					))}
					<Text size="sm">{item?.reason}</Text>
				</>
			)}
			{source && <SourceQuote {...source} />}
			{lookup && (
				<Input
					aria-label="查找其他人选"
					placeholder="输入姓名、工号、公司或岗位"
					size="small"
					disabled={disabled}
					maxLength={64}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
			)}
			{hint && (
				<Text role="status" size="xs" type="secondary">
					{hint}
				</Text>
			)}
			<ul aria-label="请选择是哪一位" className="flex flex-col gap-1">
				{candidates.map((c) => (
					<li key={c.personId}>
						<Button
							block
							className="justify-start"
							disabled={disabled}
							onClick={() => onPick(c.personId)}
							size="small"
						>
							<span className="truncate">
								{c.name}
								{c.role && (
									<span className="text-fg-tertiary">（{c.role}）</span>
								)}
							</span>
						</Button>
					</li>
				))}
			</ul>
			{error && (
				<Text as="p" className="text-error" size="sm">
					{error}
				</Text>
			)}
		</li>
	);
}
