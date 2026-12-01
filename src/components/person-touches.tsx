import { useRouter } from "@tanstack/react-router";
import { CalendarClockIcon, PencilLineIcon, TrashIcon } from "lucide-react";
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
import { Segmented } from "./ui/segmented";

export type TouchEditor = "new" | number | null;

export function PersonTouches({
	person,
	items,
	editor,
	edit,
}: {
	person: PersonDetail["person"];
	items: TouchEntry[];
	editor: TouchEditor;
	edit: (next: TouchEditor) => void;
}) {
	const router = useRouter();
	const adding = editor === "new";
	return (
		<section className="flex flex-col gap-2">
			{adding && (
				<Block className="mb-1" padding={16} variant="filled">
					<TouchForm
						draft={(text, today) =>
							draftTouch({ data: { person: person.personId, text, today } })
						}
						onCancel={() => edit(null)}
						save={async (touch) => {
							await recordTouch({ data: { person: person.personId, touch } });
							edit(null);
							await router.invalidate();
						}}
					/>
				</Block>
			)}

			{items.length > 0 ? (
				<div className="flex flex-col gap-2">
					{items.map((entry) => (
						<ContactRecord
							entry={entry}
							key={entry.id}
							editing={editor === entry.id}
							setEditing={(open) => edit(open ? entry.id : null)}
							disabled={editor !== null && editor !== entry.id}
						/>
					))}
				</div>
			) : (
				!adding && (
					<Text size="sm" type="tertiary">
						暂无联系记录。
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
	const [mode, setMode] = useState<"memo" | "manual" | "confirm">("memo");
	const assisted = draft && assist && !initial;
	const [parsing, setParsing] = useState(false);
	async function parseMemo() {
		if (!draft) return;
		setParsing(true);
		try {
			setValue(await draft(memo, localDate(new Date())));
			setMode("confirm");
		} catch {
			toast.error("未能生成草稿，可重试或手动填写");
		} finally {
			setParsing(false);
		}
	}
	const contact = touchSchema.safeParse(value);

	const modes = assisted && mode !== "confirm" && (
		<Segmented
			aria-label="登记方式"
			size="small"
			disabled={parsing || saving}
			value={mode}
			options={[
				{ value: "memo", label: "AI 整理纪要" },
				{ value: "manual", label: "手动填写" },
			]}
			onChange={setMode}
		/>
	);
	if (assisted && mode === "memo")
		return (
			<div className="flex flex-col items-start gap-3">
				{modes}
				<TextArea
					className="w-full"
					aria-label="沟通纪要"
					placeholder="粘贴聊天记录，或写下沟通情况。例如：今天电话沟通过，对平台研发岗位感兴趣，约好下周二发岗位介绍。"
					maxLength={16000}
					value={memo}
					disabled={parsing}
					onChange={(e) => setMemo(e.target.value)}
				/>
				<div className="flex w-full justify-end gap-2">
					{onCancel && (
						<Button disabled={parsing} onClick={onCancel} size="small">
							取消
						</Button>
					)}
					<Button
						disabled={!memo.trim()}
						onClick={parseMemo}
						size="small"
						type="primary"
					>
						整理为联系记录
					</Button>
				</div>
			</div>
		);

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
			{modes}
			{assisted && mode === "confirm" && (
				<div className="flex items-center justify-between gap-2">
					<Text size="sm" type="secondary">
						已按纪要填入草稿，可修改后保存。
					</Text>
					<Button
						size="small"
						type="text"
						disabled={saving}
						onClick={() => setMode("memo")}
					>
						重新整理
					</Button>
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

function ContactRecord({
	entry,
	editing,
	setEditing,
	disabled,
}: {
	entry: TouchEntry;
	editing: boolean;
	setEditing: (open: boolean) => void;
	disabled: boolean;
}) {
	const { touch } = entry;
	const router = useRouter();
	const editPanel = useId();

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
