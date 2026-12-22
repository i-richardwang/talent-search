import { useState } from "react";
import { TouchFields } from "#/components/touch-fields";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Form } from "#/components/ui/form";
import { TextArea } from "#/components/ui/input";
import { Radio, RadioGroup } from "#/components/ui/radio";
import { Tag, type TagColor } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { STATUS_FIELD } from "#/kernel/person-status";
import {
	MEMBER_NOTE_MAX,
	MEMBER_STAGES,
	type MemberStage,
} from "#/kernel/sourcing-list";
import { type Touch, touchSchema } from "#/kernel/touch";
import {
	COMMAND_LABEL,
	type CommitReceipt,
	type CopilotAmbiguous,
	type OperationPreviewItem,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";

export type ProposalEntry = {
	key: string;
	op: WorkspaceOp;
	preview: OperationPreviewItem;
	selected: boolean;
	/** 用户勾选了「确认已沟通并接管」；只对需要先确认的项有意义。 */
	confirmed: boolean;
	error?: string;
};

/** 点「确认执行」时会不会带上这一项。 */
export function included({ preview, selected, confirmed }: ProposalEntry) {
	return (
		selected &&
		(preview.status === "ready" ||
			(preview.status === "needs_confirm" && confirmed))
	);
}

export type PendingPick = {
	key: string;
	item: CopilotAmbiguous;
	error?: string;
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
	done,
	receipt,
	onSelect,
	onConfirm,
	onRevise,
}: {
	item: ProposalEntry;
	disabled: boolean;
	done: boolean;
	receipt?: CommitReceipt;
	onSelect: (selected: boolean) => void;
	onConfirm: (confirmed: boolean) => void;
	onRevise: (op: WorkspaceOp) => void;
}) {
	const { op, preview } = item;
	const [editing, setEditing] = useState(false);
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
					checked={included(item)}
					className="mt-0.5"
					disabled={locked || blocked || (guarded && !item.confirmed)}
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
					{blocked && preview.reason && (
						<Text as="p" className="text-error" size="sm">
							{preview.reason}
						</Text>
					)}
					{preview.warning && (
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
							disabled={locked}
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
					{item.error && (
						<Text as="p" className="text-error" size="sm">
							{item.error}
						</Text>
					)}
					{editable && !editing && (
						<div>
							<Button
								disabled={locked}
								onClick={() => setEditing(true)}
								outdent="start"
								size="small"
								type="text"
							>
								修改
							</Button>
						</div>
					)}
					{editable && editing && isTouchOp(op) && (
						<TouchEditor
							disabled={locked}
							onCancel={() => setEditing(false)}
							onSave={(next) => {
								setEditing(false);
								onRevise(next);
							}}
							op={op}
						/>
					)}
					{editable && editing && op.kind === "list_upsert_member" && (
						<MemberEditor
							disabled={locked}
							onCancel={() => setEditing(false)}
							onSave={(next) => {
								setEditing(false);
								onRevise(next);
							}}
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
	const [touch, setTouch] = useState<Touch>(op.touch);
	const [error, setError] = useState<string>();

	function save() {
		const parsed = touchSchema.safeParse(touch);
		if (!parsed.success)
			return setError(parsed.error.issues[0]?.message ?? "请检查填写内容");
		onSave({ ...op, touch: parsed.data });
	}

	return (
		<div className="flex flex-col gap-3 rounded-md bg-fill-tertiary p-3">
			<TouchFields error={error} onChange={setTouch} value={touch} />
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

export function AmbiguousItem({
	entry,
	disabled,
	onPick,
}: {
	entry: PendingPick;
	disabled: boolean;
	onPick: (personId: string) => void;
}) {
	const { item } = entry;
	return (
		<div className="flex flex-col gap-2 rounded-md bg-fill-tertiary p-3">
			<div className="flex flex-wrap items-center gap-2">
				<Tag color="warning" size="small">
					{COMMAND_LABEL[item.draft.kind]}
				</Tag>
				<Text size="sm">{item.reason}</Text>
			</div>
			<ul aria-label="请选择是哪一位" className="flex flex-col gap-1">
				{item.candidates.map((c) => (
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
			{entry.error && (
				<Text as="p" className="text-error" size="sm">
					{entry.error}
				</Text>
			)}
		</div>
	);
}
