import { useRouter } from "@tanstack/react-router";
import { PencilLineIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Form } from "#/components/ui/form";
import { confirmModal } from "#/components/ui/modal";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import type { TouchTakeover } from "#/kernel/candidates";
import { localDate } from "#/kernel/format";
import { protectedNotice, STATUS_FIELD } from "#/kernel/person-status";
import {
	changedTouchFields,
	type Touch,
	type TouchEntry,
	touchSchema,
} from "#/kernel/touch";
import { draftTouch, reviseTouch } from "#/surfaces/rpc/talent-functions";
import { saveTouch } from "./confirmed-writes";
import type { CurrentOwner } from "./person-owner";
import { DayText, IntentTag } from "./person-status";
import { SourceQuote } from "./source-quote";
import { emptyTouch, TouchFields } from "./touch-fields";
import { Alert } from "./ui/alert";
import { Checkbox } from "./ui/checkbox";
import { TextArea } from "./ui/input";
import { Radio, RadioGroup } from "./ui/radio";
import { useViewerPermissions } from "./viewer-permissions";

export function PersonTouches({
	items,
	today,
	canRecord,
}: {
	items: TouchEntry[];
	today: string;
	canRecord: boolean;
}) {
	const [editing, setEditing] = useState<TouchEntry | null>(null);
	if (!items.length)
		return (
			<Empty
				description={
					canRecord
						? "联系过之后，用页头的「登记联系」记下这次沟通。"
						: "同事联系过之后，记录会出现在这里。"
				}
				title="还没有联系记录"
			/>
		);
	return (
		<section aria-label="联系记录" className="flex flex-col gap-2">
			{items.map((entry) => (
				<ContactRecord
					disabled={editing !== null && editing.id !== entry.id}
					initial={editing?.id === entry.id ? editing.touch : undefined}
					entry={entry}
					key={entry.id}
					setEditing={(open) => setEditing(open ? entry : null)}
					today={today}
				/>
			))}
		</section>
	);
}

export function NewPersonTouch({
	personId,
	owner,
	onClose,
}: {
	personId: string;
	owner: CurrentOwner;
	onClose: () => void;
}) {
	const router = useRouter();
	return (
		<TouchForm
			draft={(text, today) =>
				draftTouch({ data: { person: personId, text, today } })
			}
			onCancel={onClose}
			owner={owner}
			save={async (touch, takeover) => {
				if (!(await saveTouch(personId, touch, takeover))) return false;
				onClose();
				await router.invalidate();
				return true;
			}}
		/>
	);
}

export function TouchForm({
	draft,
	initial,
	owner,
	onCancel,
	save,
}: {
	draft?: (text: string, today: string) => Promise<Touch>;
	initial?: Touch;
	owner?: CurrentOwner;
	onCancel?: () => void;
	/** 返回 false 表示用户中途放弃，表单留在原处。 */
	save: (value: Touch, takeover?: TouchTakeover) => Promise<boolean>;
}) {
	const [value, setValue] = useState<Touch>(
		() =>
			initial ?? {
				...emptyTouch,
				touched: localDate(new Date()),
			},
	);
	const [busy, setBusy] = useState(false);
	const { assist, viewerId } = useViewerPermissions();
	const [memo, setMemo] = useState("");
	const [mode, setMode] = useState<"memo" | "manual" | "confirm">("memo");
	const draftFromMemo = assist && !initial ? draft : undefined;
	const otherOwner =
		!initial && owner?.id && owner.id !== viewerId ? owner : null;
	const [takeover, setTakeover] = useState(() =>
		otherOwner ? !otherOwner.activeProtection : false,
	);
	const ownerNotice = otherOwner && (
		<div className="flex w-full flex-col gap-2">
			{otherOwner.activeProtection && (
				<Alert
					title={`${protectedNotice(otherOwner.name)}，联系前先和对方沟通，免得重复打扰候选人`}
					type="warning"
				/>
			)}
			<Checkbox
				checked={takeover}
				disabled={busy}
				onChange={setTakeover}
				size={14}
			>
				<Text size="xs" type="secondary">
					同时接手 {otherOwner.name} 的跟进
				</Text>
			</Checkbox>
		</div>
	);

	const modes = draftFromMemo && mode !== "confirm" && (
		<RadioGroup
			aria-label="登记方式"
			className="flex flex-wrap gap-x-4 gap-y-2"
			disabled={busy}
			value={mode}
			onChange={(next) => setMode(next === "manual" ? "manual" : "memo")}
		>
			<Radio value="memo">AI 整理纪要</Radio>
			<Radio value="manual">手动填写</Radio>
		</RadioGroup>
	);
	if (draftFromMemo && mode === "memo")
		return (
			<div className="flex flex-col items-start gap-3">
				{ownerNotice}
				{modes}
				<TextArea
					className="w-full"
					aria-label="沟通纪要"
					placeholder="粘贴聊天记录，或写下沟通情况。例如：今天电话沟通过，对平台研发岗位感兴趣，约好下周二发岗位介绍。"
					maxLength={16000}
					value={memo}
					disabled={busy}
					onChange={(e) => setMemo(e.target.value)}
				/>
				<div className="flex w-full justify-end gap-2">
					{onCancel && (
						<Button disabled={busy} onClick={onCancel} size="small">
							取消
						</Button>
					)}
					<Button
						disabled={!memo.trim() || busy}
						loading={busy}
						onClick={async () => {
							if (busy) return;
							setBusy(true);
							try {
								setValue(await draftFromMemo(memo, localDate(new Date())));
								setMode("confirm");
							} catch (error) {
								toast.error(
									error instanceof Error && error.message
										? error.message
										: "未能生成草稿，原话已保留，可切换为手动填写",
								);
							} finally {
								setBusy(false);
							}
						}}
						size="small"
						type="primary"
					>
						整理为联系记录
					</Button>
				</div>
			</div>
		);

	const contact = touchSchema.safeParse(value);
	return (
		<Form
			layout="vertical"
			onFormSubmit={async () => {
				if (busy || !contact.success) return;
				setBusy(true);
				try {
					const saved = await save(
						contact.data,
						otherOwner && takeover ? "direct" : undefined,
					);
					if (saved) toast.success("联系记录已保存");
				} catch (error) {
					toast.error(
						error instanceof Error
							? error.message
							: "联系记录未保存，请稍后重试",
					);
				} finally {
					setBusy(false);
				}
			}}
		>
			{ownerNotice}
			{modes}
			{draftFromMemo && mode === "confirm" && (
				<div className="flex items-center justify-between gap-2">
					<Text size="sm" type="secondary">
						已按纪要填入草稿，可修改后保存。
					</Text>
					<Button
						size="small"
						type="text"
						disabled={busy}
						onClick={() => setMode("memo")}
					>
						重新整理
					</Button>
				</div>
			)}

			{draftFromMemo && mode !== "memo" && memo.trim() && (
				<SourceQuote
					text={memo}
					notes={value.notes}
					disabled={busy}
					onChange={(notes) => setValue({ ...value, notes })}
				/>
			)}
			<TouchFields
				disabled={busy}
				error={contact.error?.issues[0]?.message}
				onChange={setValue}
				value={value}
			/>
			<div className="flex justify-end gap-2">
				{onCancel && (
					<Button disabled={busy} onClick={onCancel} size="small">
						取消
					</Button>
				)}
				<Button
					disabled={!contact.success}
					htmlType="submit"
					loading={busy}
					size="small"
					type="primary"
				>
					{!initial ? "保存联系记录" : "保存修改"}
				</Button>
			</div>
		</Form>
	);
}

function ContactRecord({
	entry,
	initial,
	setEditing,
	disabled,
	today,
}: {
	entry: TouchEntry;
	initial?: Touch;
	setEditing: (open: boolean) => void;
	disabled: boolean;
	today: string;
}) {
	const { touch } = entry;
	const editing = initial !== undefined;
	const router = useRouter();

	async function revise(next: Touch | null) {
		const changes = next && changedTouchFields(initial ?? touch, next);
		if (changes === null || Object.keys(changes).length)
			await reviseTouch({ data: { id: entry.id, touch: changes } });
		setEditing(false);
		await router.invalidate();
	}

	return (
		<Block gap={8} padding={12} variant="outlined">
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<Text size="sm" weight="medium">
						{entry.author}
					</Text>
					<Text className="tabular-nums" size="xs" type="tertiary">
						<DayText date={touch.touched ?? entry.created} today={today} />
					</Text>
					{touch.intent && <IntentTag intent={touch.intent} />}
				</div>
				{entry.canEdit && (
					<div className="flex shrink-0 items-center gap-0.5">
						<ActionIcon
							active={editing}
							aria-pressed={editing}
							icon={PencilLineIcon}
							disabled={disabled}
							onClick={() => setEditing(!editing)}
							size="small"
							title={editing ? "取消修改" : "修改记录"}
						/>
						<ActionIcon
							disabled={disabled}
							icon={TrashIcon}
							onClick={() =>
								confirmModal({
									title: "删除这条联系记录？",
									content: `${entry.author} 登记的这条记录将被删除，此操作无法撤销。`,
									okText: "删除记录",
									onOk: async () => {
										try {
											await revise(null);
											toast.success("联系记录已删除");
										} catch (e) {
											toast.error("联系记录未删除，请稍后重试");
											throw e;
										}
									},
								})
							}
							size="small"
							title="删除记录"
						/>
					</div>
				)}
			</div>

			{editing ? (
				<Block padding={12} variant="filled">
					<TouchForm
						initial={initial}
						onCancel={() => setEditing(false)}
						save={async (next) => {
							await revise(next);
							return true;
						}}
					/>
				</Block>
			) : (
				<>
					{touch.nextFollowUp && (
						<Text className="tabular-nums" size="xs" type="secondary">
							{STATUS_FIELD.nextFollowUp}{" "}
							<DayText date={touch.nextFollowUp} today={today} />
						</Text>
					)}
					{touch.notes && (
						<p className="read-cjk whitespace-pre-wrap text-sm">
							{touch.notes}
						</p>
					)}
				</>
			)}
		</Block>
	);
}
