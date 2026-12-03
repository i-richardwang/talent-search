import { useRouter } from "@tanstack/react-router";
import { CalendarClockIcon, PencilLineIcon, TrashIcon } from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Form } from "#/components/ui/form";
import { Icon } from "#/components/ui/icon";
import { confirmModal } from "#/components/ui/modal";
import { Tag, type TagColor } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { type Touch, type TouchIntent, touchSchema } from "#/ingestion/touch";
import { localDate } from "#/lib/format";
import type { TouchTakeover } from "#/lib/talent-pool";
import type { PersonDetail } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import {
	draftTouch,
	recordTouch,
	reviseTouch,
} from "#/server/talent-functions";
import { OwnerNotice, type OwnerNoticeTarget } from "./person-owner";
import { usePoolPermissions } from "./pool-permissions";
import { emptyTouch, TouchFields } from "./touch-fields";
import { Checkbox } from "./ui/checkbox";
import { TextArea } from "./ui/input";
import { Segmented } from "./ui/segmented";

export type TouchEditor = "new" | number | null;

const TOUCH_INTENT_COLOR: Record<TouchIntent, TagColor> = {
	积极看机会: "success",
	开放可聊: "success",
	推进中: "info",
	暂不看机会: "warning",
	暂不联系: "error",
};

/** 按触达意向映射到系统语义色，未命中时回退到中性灰填充。 */
export function touchIntentColor(intent?: string | null): TagColor | undefined {
	return intent && Object.hasOwn(TOUCH_INTENT_COLOR, intent)
		? TOUCH_INTENT_COLOR[intent as TouchIntent]
		: undefined;
}

export function PersonTouches({
	person,
	owner,
	items,
	editor,
	edit,
	onAdd,
	flat = false,
}: {
	person: PersonDetail["person"];
	owner?: OwnerNoticeTarget;
	items: TouchEntry[];
	editor: TouchEditor;
	edit: (next: TouchEditor) => void;
	/** 空态时提供轻量快捷登记入口，避免往返顶部栏。 */
	onAdd?: () => void;
	/** 外层已有卡片描边（如独立档案右栏）时去掉条目外框，改用细分隔线。 */
	flat?: boolean;
}) {
	const adding = editor === "new";
	return (
		<section className="flex flex-col gap-2">
			{adding && (
				<Block className="mb-1" padding={16} variant="filled">
					<NewPersonTouch
						owner={owner}
						personId={person.personId}
						onClose={() => edit(null)}
					/>
				</Block>
			)}

			{items.length > 0 ? (
				<div
					className={
						flat
							? "flex flex-col divide-y divide-border-secondary"
							: "flex flex-col gap-2"
					}
				>
					{items.map((entry) => (
						<ContactRecord
							entry={entry}
							flat={flat}
							key={entry.id}
							editing={editor === entry.id}
							setEditing={(open) => edit(open ? entry.id : null)}
							disabled={editor !== null && editor !== entry.id}
						/>
					))}
				</div>
			) : (
				!adding && (
					<div className="flex items-center justify-between gap-2">
						<Text size="sm" type="tertiary">
							暂无联系记录。
						</Text>
						{onAdd && (
							<Button onClick={onAdd} size="small" type="text">
								登记联系
							</Button>
						)}
					</div>
				)
			)}
		</section>
	);
}

export function NewPersonTouch({
	personId,
	owner,
	onClose,
}: {
	personId: string;
	owner?: OwnerNoticeTarget;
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
				await recordTouch({ data: { person: personId, touch, takeover } });
				onClose();
				await router.invalidate();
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
	owner?: OwnerNoticeTarget;
	onCancel?: () => void;
	/** 新建时归属他人的候选人带上接管的选择；编辑已有记录不涉及跟进人。 */
	save: (value: Touch, takeover?: TouchTakeover) => Promise<void>;
}) {
	const [value, setValue] = useState<Touch>(
		() =>
			initial ?? {
				...emptyTouch,
				touched: localDate(new Date()),
			},
	);
	const [busy, setBusy] = useState(false);
	const { assist, viewerId } = usePoolPermissions();
	const [memo, setMemo] = useState("");
	const [mode, setMode] = useState<"memo" | "manual" | "confirm">("memo");
	const draftFromMemo = assist && !initial ? draft : undefined;
	const otherOwner =
		!initial && owner?.id && owner.id !== viewerId ? owner : null;
	// 保护期外默认接管，保护期内默认不接管：勾选即表示已与原跟进人沟通。
	const [takeover, setTakeover] = useState(() =>
		otherOwner ? !otherOwner.activeProtection : false,
	);
	const ownerNotice = otherOwner && (
		<div className="flex w-full flex-col gap-2">
			<OwnerNotice owner={otherOwner} viewerId={viewerId} />
			<Checkbox
				checked={takeover}
				disabled={busy}
				onChange={setTakeover}
				size={14}
			>
				<Text size="xs" type="secondary">
					{otherOwner.activeProtection
						? `我已与 ${otherOwner.name} 沟通，同时接管为我负责`
						: "同时接管为我负责（后续待跟进提醒将归属你）"}
				</Text>
			</Checkbox>
		</div>
	);

	const modes = draftFromMemo && mode !== "confirm" && (
		<Segmented
			aria-label="登记方式"
			size="small"
			disabled={busy}
			value={mode}
			options={[
				{ value: "memo", label: "AI 整理纪要" },
				{ value: "manual", label: "手动填写" },
			]}
			onChange={setMode}
		/>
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
						disabled={!memo.trim()}
						onClick={async () => {
							setBusy(true);
							try {
								setValue(await draftFromMemo(memo, localDate(new Date())));
								setMode("confirm");
							} catch {
								toast.error("未能生成草稿，可重试或手动填写");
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
					await save(
						contact.data,
						otherOwner && takeover
							? otherOwner.activeProtection
								? "confirm"
								: "direct"
							: undefined,
					);
					toast.success("联系记录已保存");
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
	editing,
	setEditing,
	disabled,
	flat,
}: {
	entry: TouchEntry;
	editing: boolean;
	setEditing: (open: boolean) => void;
	disabled: boolean;
	flat: boolean;
}) {
	const { touch } = entry;
	const router = useRouter();

	async function revise(next: Touch | null) {
		await reviseTouch({ data: { id: entry.id, touch: next } });
		setEditing(false);
		await router.invalidate();
	}

	const body = (
		<>
			<div className="flex items-start justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<Text size="sm" weight="medium">
						{entry.author}
					</Text>
					<Text className="tabular-nums" size="xs" type="tertiary">
						{touch.touched ?? `登记于 ${entry.created}`}
					</Text>
					{touch.intent && (
						<Tag color={touchIntentColor(touch.intent)} size="small">
							{touch.intent}
						</Tag>
					)}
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
				<Block className="mt-1" padding={12} variant="filled">
					<TouchForm
						initial={touch}
						onCancel={() => setEditing(false)}
						save={revise}
					/>
				</Block>
			) : (
				<>
					{touch.nextFollowUp && (
						<p className="flex items-center gap-1.5 text-fg-secondary text-xs tabular-nums">
							<Icon
								className="text-fg-tertiary"
								icon={CalendarClockIcon}
								size={14}
							/>
							下次跟进 · {touch.nextFollowUp}
						</p>
					)}

					{touch.notes && (
						<p className="read-cjk whitespace-pre-wrap text-fg text-sm">
							{touch.notes}
						</p>
					)}
				</>
			)}
		</>
	);

	if (flat) {
		return (
			<div className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
				{body}
			</div>
		);
	}

	return (
		<Block gap={8} padding={12} variant="outlined">
			{body}
		</Block>
	);
}
