import { useRouter } from "@tanstack/react-router";
import {
	CalendarClockIcon,
	MessageSquareTextIcon,
	PencilLineIcon,
	PlusIcon,
	TrashIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Collapsible } from "#/components/ui/collapsible";
import { Form } from "#/components/ui/form";
import { Icon } from "#/components/ui/icon";
import { confirmModal } from "#/components/ui/modal";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { type Touch, touchSchema } from "#/ingestion/touch";
import { localDate } from "#/lib/format";
import { cn } from "#/lib/utils";
import type { PersonDetail } from "#/search/result";
import type { TouchEntry } from "#/server/person-touches";
import {
	draftTouch,
	recordTouch,
	reviseTouch,
} from "#/server/talent-functions";
import { usePoolPermissions } from "./pool-permissions";
import { emptyTouch, TouchFields } from "./touch-fields";
import { TextArea } from "./ui/input";

export function PersonTouches({
	person,
	items,
	variant = "pane",
}: {
	person: PersonDetail["person"];
	items: TouchEntry[];
	/** `pane` 对齐工作台右栏带图标小节，`drawer` 对齐数据页抽屉的 `DetailSection`。 */
	variant?: "pane" | "drawer";
}) {
	const router = useRouter();
	const panel = useId();
	const [adding, setAdding] = useState(false);
	const { operate } = usePoolPermissions();
	const candidate = operate && person.talentType === "外部候选人";
	if (!candidate && !items.length) return null;

	const drawer = variant === "drawer";

	return (
		<section className="flex flex-col gap-2">
			<div
				className={cn(
					"flex items-center justify-between gap-2",
					!drawer && "px-2 py-1",
				)}
			>
				<h3
					className={cn(
						"flex",
						drawer ? "items-baseline gap-1.5" : "items-center gap-2",
					)}
				>
					{!drawer && (
						<Icon
							className="text-fg-tertiary"
							icon={MessageSquareTextIcon}
							size={16}
						/>
					)}
					<Text size="sm" type="secondary" weight="medium">
						联系记录
					</Text>
					{items.length > 0 && (
						<Text className="tabular-nums" size="xs" type="quaternary">
							{items.length} 条
						</Text>
					)}
				</h3>
				{candidate && (
					<Button
						aria-controls={adding ? panel : undefined}
						aria-expanded={adding}
						icon={adding ? undefined : PlusIcon}
						onClick={() => setAdding((open) => !open)}
						size="small"
						type={adding ? "text" : "default"}
					>
						{adding ? "收起" : "登记联系"}
					</Button>
				)}
			</div>

			{candidate && (
				<Collapsible id={panel} open={adding}>
					<Block className="mb-1" padding={16} variant="filled">
						<TouchForm
							draft={(text, today) =>
								draftTouch({ data: { person: person.personId, text, today } })
							}
							onCancel={() => setAdding(false)}
							save={async (touch) => {
								await recordTouch({ data: { person: person.personId, touch } });
								setAdding(false);
								await router.invalidate();
							}}
						/>
					</Block>
				</Collapsible>
			)}

			{items.length > 0 ? (
				<div className="flex flex-col gap-2">
					{items.map((entry) => (
						<ContactRecord entry={entry} key={entry.id} />
					))}
				</div>
			) : (
				candidate &&
				!adding && (
					<Text
						className={cn(!drawer && "px-2", "py-1")}
						size="sm"
						type="tertiary"
					>
						还没有联系记录，点击右上角「登记联系」记录沟通情况。
					</Text>
				)
			)}
		</section>
	);
}

export function TouchForm({
	draft,
	initial,
	onCancel,
	save,
}: {
	draft?: (text: string, today: string) => Promise<Touch>;
	initial?: Touch;
	onCancel?: () => void;
	save: (value: Touch) => Promise<void>;
}) {
	const [value, setValue] = useState<Touch>(
		() =>
			initial ?? {
				...emptyTouch,
				touched: localDate(new Date()),
			},
	);
	const [saving, setSaving] = useState(false);
	const { assist } = usePoolPermissions();
	const [memo, setMemo] = useState("");
	const [open, setOpen] = useState(false);
	const [parsing, setParsing] = useState(false);
	async function parseMemo() {
		if (!draft) return;
		setParsing(true);
		try {
			setValue(await draft(memo, localDate(new Date())));
			setOpen(false);
			toast.success("已填入草稿，请确认后保存");
		} catch {
			toast.error("未能生成草稿，可重试或手动填写");
		} finally {
			setParsing(false);
		}
	}
	const contact = touchSchema.safeParse(value);

	return (
		<Form
			layout="vertical"
			onFormSubmit={async () => {
				if (parsing || saving || !contact.success) return;
				setSaving(true);
				try {
					await save(contact.data);
					toast.success("联系记录已保存");
				} catch {
					toast.error("联系记录未保存，请稍后重试");
				} finally {
					setSaving(false);
				}
			}}
		>
			{draft && assist && (
				<div className="flex flex-col items-start gap-2">
					<Button
						size="small"
						disabled={saving || parsing}
						onClick={() => setOpen(!open)}
					>
						用 AI 整理沟通纪要
					</Button>
					{open && (
						<>
							<TextArea
								aria-label="沟通纪要"
								placeholder="粘贴沟通纪要或聊天记录"
								maxLength={16000}
								value={memo}
								disabled={parsing}
								onChange={(e) => setMemo(e.target.value)}
							/>
							<Button
								disabled={!memo.trim()}
								loading={parsing}
								onClick={parseMemo}
							>
								生成草稿
							</Button>
						</>
					)}
				</div>
			)}
			<TouchFields
				disabled={parsing || saving}
				error={contact.error?.issues[0]?.message}
				onChange={setValue}
				value={value}
			/>
			<div className="flex justify-end gap-2">
				{onCancel && (
					<Button disabled={saving} onClick={onCancel} size="small">
						取消
					</Button>
				)}
				<Button
					disabled={parsing || !contact.success}
					htmlType="submit"
					loading={saving}
					size="small"
					type="primary"
				>
					{!initial ? "保存联系记录" : "保存修改"}
				</Button>
			</div>
		</Form>
	);
}

function ContactRecord({ entry }: { entry: TouchEntry }) {
	const { touch } = entry;
	const router = useRouter();
	const editPanel = useId();
	const [editing, setEditing] = useState(false);

	async function revise(next: Touch | null) {
		await reviseTouch({ data: { id: entry.id, touch: next } });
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
						{touch.touched ?? `登记于 ${entry.created}`}
					</Text>
					{touch.intent && <Tag size="small">{touch.intent}</Tag>}
				</div>
				{entry.canEdit && (
					<div className="flex shrink-0 items-center gap-0.5">
						<ActionIcon
							aria-controls={editing ? editPanel : undefined}
							aria-expanded={editing}
							icon={PencilLineIcon}
							onClick={() => setEditing((open) => !open)}
							size="small"
							title={editing ? "取消修改" : "修改记录"}
						/>
						<ActionIcon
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

			{!editing && touch.nextFollowUp && (
				<p className="flex items-center gap-1.5 text-fg-secondary text-xs tabular-nums">
					<Icon
						className="text-fg-tertiary"
						icon={CalendarClockIcon}
						size={14}
					/>
					下次跟进 · {touch.nextFollowUp}
				</p>
			)}

			{!editing && touch.notes && (
				<p className="read-cjk whitespace-pre-wrap text-fg text-sm">
					{touch.notes}
				</p>
			)}

			<Collapsible id={editPanel} open={editing}>
				<Block className="mt-1" padding={12} variant="filled">
					<TouchForm
						initial={touch}
						onCancel={() => setEditing(false)}
						save={revise}
					/>
				</Block>
			</Collapsible>
		</Block>
	);
}
