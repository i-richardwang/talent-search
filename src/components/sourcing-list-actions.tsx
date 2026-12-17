import { Link, useRouter } from "@tanstack/react-router";
import { PencilLineIcon, PlusIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import type { ListVisibility, MemberStage } from "#/kernel/sourcing-list";
import type { SourcingCommand } from "#/kernel/workspace-ops";
import {
	loadChoices,
	loadLists,
	saveList,
} from "#/surfaces/rpc/list-functions";
import { loadMyOrganizations } from "#/surfaces/rpc/people-functions";
import { OrgPicker, useOrganizationDirectory } from "./org-picker";
import { ActionIcon } from "./ui/action-icon";
import { Button, type ButtonProps } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Form } from "./ui/form";
import { Icon } from "./ui/icon";
import { Input, TextArea } from "./ui/input";
import { confirmModal, Modal, ModalBody, ModalFooter } from "./ui/modal";
import { Popover } from "./ui/popover";
import { Radio, RadioGroup } from "./ui/radio";
import { ScrollArea } from "./ui/scroll-area";
import { TextLink } from "./ui/text-link";
import { toast } from "./ui/toast";

type List = Awaited<ReturnType<typeof loadLists>>[number];

/** 更新清单并在失败时弹出提示后继续抛错，供就地编辑保留输入态。 */
export async function applyListOrThrow(data: SourcingCommand) {
	try {
		return await saveList({ data });
	} catch (error) {
		toast.error("清单更新失败，请刷新后重试");
		throw error;
	}
}

export function applyList(data: SourcingCommand) {
	return applyListOrThrow(data).catch(() => null);
}

type Member = { personId: string; name: string };

export function useListMember(listId: string) {
	const router = useRouter();

	async function changeStage(member: Member, stage: MemberStage) {
		const ok = await applyList({
			kind: "list_upsert_member",
			listId,
			personId: member.personId,
			stage,
		});
		if (!ok) return;
		toast.success(`${member.name} 已移到「${stage}」`);
		await router.invalidate();
	}

	async function changeNote(member: Member, note: string) {
		await applyListOrThrow({
			kind: "list_upsert_member",
			listId,
			personId: member.personId,
			note,
		});
		await router.invalidate();
	}

	function remove(member: Member) {
		confirmModal({
			content: `${member.name} 在这份清单里的阶段和备注会一起删掉，删了不能恢复，人可以再加回来。`,
			okText: "移出",
			onOk: async () => {
				if (
					await applyList({
						kind: "list_remove_member",
						listId,
						personId: member.personId,
					})
				) {
					toast.success("已移出清单");
					await router.invalidate();
				}
			},
			title: `把 ${member.name} 移出清单？`,
		});
	}

	return { changeNote, changeStage, remove };
}

function ChoiceList({
	label,
	options,
	value,
	onChange,
}: {
	label: string;
	options: { id: string; title: string }[];
	value: string;
	onChange: (id: string) => void;
}) {
	const [query, setQuery] = useState("");
	const current = options.find((o) => o.id === value);
	const visible = options.filter((o) =>
		o.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
	);
	return (
		<div className="flex min-h-0 flex-col gap-2">
			<Input
				aria-label={label}
				placeholder={label}
				prefix={
					<Icon className="text-fg-tertiary" icon={SearchIcon} size="small" />
				}
				value={query}
				onChange={(e) => setQuery(e.target.value)}
			/>
			<ScrollArea className="max-h-48" scrollFade>
				<RadioGroup
					aria-label={label}
					value={value}
					onChange={onChange}
					className="flex flex-col"
				>
					{visible.map((option) => (
						<Radio
							row
							key={option.id}
							aria-label={option.title}
							value={option.id}
						>
							{option.title}
						</Radio>
					))}
				</RadioGroup>
				{!visible.length && (
					<p className="p-2 text-sm text-fg-secondary">
						没有匹配项，请更换关键词。
					</p>
				)}
			</ScrollArea>
			{current && !visible.includes(current) && (
				<p className="text-xs text-fg-secondary">当前选择 · {current.title}</p>
			)}
		</div>
	);
}

export function ListEditor({
	list,
	done,
	buttonType,
	buttonSize,
	open,
	onOpenChange,
}: {
	done: (id: string) => Promise<void>;
} & (
	| {
			list?: undefined;
			buttonType?: ButtonProps["type"];
			buttonSize?: ButtonProps["size"];
			open?: undefined;
			onOpenChange?: undefined;
	  }
	| {
			list: List;
			buttonType?: undefined;
			buttonSize?: undefined;
			open: boolean;
			onOpenChange: (open: boolean) => void;
	  }
)) {
	const [choices, setChoices] = useState<Awaited<
		ReturnType<typeof loadChoices>
	> | null>(null);
	const [name, setName] = useState("");
	const [brief, setBrief] = useState("");
	const [root, setRoot] = useState("");
	const [visibility, setVisibility] = useState<ListVisibility>("private");
	const [orgPath, setOrgPath] = useState("");
	const [saving, setSaving] = useState(false);
	const organizations = useOrganizationDirectory(
		() => loadMyOrganizations(),
		false,
	);

	async function openEditor() {
		try {
			const recent = await loadChoices();
			if (list?.root && !recent.some((x) => x.id === list.root))
				recent.unshift({ id: list.root, title: list.title });
			const nextVisibility: ListVisibility = list?.visibility ?? "private";
			setChoices(recent);
			setName(list?.name ?? "");
			setBrief(list?.brief ?? "");
			setRoot(list?.root ?? "");
			setVisibility(nextVisibility);
			setOrgPath(list?.orgPath ?? "");
			if (nextVisibility === "org") organizations.request();
		} catch {
			toast.error("未能载入最近搜索");
			onOpenChange?.(false);
		}
	}

	const syncOpen = useEffectEvent(() => {
		void openEditor();
	});

	useEffect(() => {
		if (open) syncOpen();
		else if (open === false) setChoices(null);
	}, [open]);

	const close = () => {
		setChoices(null);
		onOpenChange?.(false);
	};

	return (
		<>
			{!list && (
				<Button
					icon={PlusIcon}
					onClick={() => openEditor()}
					size={buttonSize}
					type={buttonType}
				>
					新建清单
				</Button>
			)}
			<Modal
				open={choices !== null}
				closable={!saving}
				title={list ? "编辑清单" : "新建清单"}
				onCancel={close}
			>
				<ModalBody className="flex flex-col gap-4">
					<Form.Field label="名称">
						<Input
							aria-label="清单名称"
							value={name}
							maxLength={80}
							onChange={(e) => setName(e.target.value)}
						/>
					</Form.Field>
					<Form.Field label="岗位或盘点说明">
						<TextArea
							value={brief}
							maxLength={1000}
							onChange={(e) => setBrief(e.target.value)}
						/>
					</Form.Field>
					<Form.Field
						desc="默认仅自己可见；组织共享后，该部门及持有上级范围的同事可查看并协同推进阶段与备注"
						label="可见范围"
					>
						<RadioGroup
							aria-label="可见范围"
							className="flex flex-wrap gap-x-4 gap-y-2"
							disabled={saving}
							onChange={(next) => {
								if (next === "org") organizations.request();
								setVisibility(next === "org" ? "org" : "private");
							}}
							value={visibility}
						>
							<Radio value="private">仅自己可见</Radio>
							<Radio value="org">组织共享</Radio>
						</RadioGroup>
					</Form.Field>
					{visibility === "org" && (
						<Form.Field label="共享组织">
							<OrgPicker
								disabled={saving}
								{...organizations.picker}
								onChange={(paths) => setOrgPath(paths[0] ?? "")}
								single
								value={orgPath ? [orgPath] : []}
							/>
						</Form.Field>
					)}
					<fieldset className="min-w-0">
						<legend className="mb-2 text-sm font-medium">
							关联搜索（最近 20 次）
						</legend>
						<ChoiceList
							label="查找搜索记录"
							value={root}
							onChange={setRoot}
							options={[{ id: "", title: "不关联搜索" }, ...(choices ?? [])]}
						/>
					</fieldset>
				</ModalBody>
				<ModalFooter>
					<Button disabled={saving} onClick={close}>
						取消
					</Button>
					<Button
						type="primary"
						disabled={!name.trim() || (visibility === "org" && !orgPath)}
						loading={saving}
						onClick={async () => {
							setSaving(true);
							try {
								const share = {
									visibility,
									orgPath: visibility === "org" ? orgPath : null,
								};
								const result = await applyList(
									list
										? {
												kind: "list_update",
												listId: list.id,
												name,
												brief,
												root: root || null,
												...share,
											}
										: {
												kind: "create_list",
												name,
												brief,
												root: root || null,
												...share,
											},
								);
								if (result) {
									close();
									await done(result.list);
								}
							} finally {
								setSaving(false);
							}
						}}
					>
						保存清单
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}

export function CollectToList({
	people,
	root,
	manage = false,
	buttonType,
	label = manage ? "管理关联" : people.length ? "加入清单" : "关联到寻访清单",
	trigger,
}: {
	people: string[];
	root?: string;
	label?: string;
	manage?: boolean;
	buttonType?: ButtonProps["type"];
	trigger?: (open: () => Promise<void>, loading: boolean) => ReactNode;
}) {
	const router = useRouter();
	const [options, setOptions] = useState<List[] | null>(null);
	const [target, setTarget] = useState("");
	const [name, setName] = useState("");
	const [bind, setBind] = useState(true);
	const [opening, setOpening] = useState(false);
	const [saving, setSaving] = useState(false);
	async function open() {
		if (opening) return;
		setOpening(true);
		try {
			const lists = (await loadLists()).filter(
				(l) => l.canEditMembers && (people.length > 0 || l.isOwner),
			);
			setOptions(lists);
			const linked =
				people.length === 0 ? lists.find((l) => l.root === root) : undefined;
			setTarget(linked?.id ?? lists[0]?.id ?? "");
			setName("");
			setBind(true);
		} catch {
			toast.error("未能载入寻访清单");
		} finally {
			setOpening(false);
		}
	}
	return (
		<>
			{trigger ? (
				trigger(open, opening)
			) : manage ? (
				<ActionIcon
					disabled={opening}
					size="small"
					title={label}
					icon={PencilLineIcon}
					onClick={open}
				/>
			) : (
				<Button loading={opening} size="small" onClick={open} type={buttonType}>
					{label}
				</Button>
			)}
			<Modal
				open={options !== null}
				closable={!saving}
				onCancel={() => setOptions(null)}
				title={label}
			>
				<ModalBody className="flex flex-col gap-3">
					<ChoiceList
						label="查找寻访清单"
						value={target}
						onChange={setTarget}
						options={[
							...(options ?? []).map((l) => ({
								id: l.id,
								title:
									l.name +
									(l.visibility === "org" ? " · 组织共享" : "") +
									(!people.length && l.root === root
										? " · 已关联当前搜索"
										: ""),
							})),
							{ id: "", title: "新建清单" },
						]}
					/>
					{!target && (
						<>
							<Input
								aria-label="新清单名称"
								placeholder="清单名称"
								maxLength={80}
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
							{root && people.length > 0 && (
								<Checkbox checked={bind} onChange={setBind}>
									同时关联当前搜索需求
								</Checkbox>
							)}
						</>
					)}
					{target &&
						!people.length &&
						options?.some(
							(l) => l.id === target && l.root && l.root !== root,
						) && <p>保存后将替换该清单的关联搜索。</p>}
				</ModalBody>
				<ModalFooter>
					<Button disabled={saving} onClick={() => setOptions(null)}>
						取消
					</Button>
					<Button
						type="primary"
						disabled={!target && !name.trim()}
						loading={saving}
						onClick={async () => {
							setSaving(true);
							try {
								const result = await applyList(
									!target
										? {
												kind: "create_list",
												name,
												root: bind && root ? root : null,
												members: people.map((personId) => ({ personId })),
											}
										: people.length
											? { kind: "list_add_people", listId: target, people }
											: {
													kind: "list_update",
													listId: target,
													root: root ?? null,
												},
								);
								if (result) {
									setOptions(null);
									toast.success(
										people.length
											? [
													result.added && `已加入 ${result.added} 人`,
													result.existing && `已在清单 ${result.existing} 人`,
													result.skipped && `无权查看 ${result.skipped} 人`,
												]
													.filter(Boolean)
													.join("，")
											: "已关联搜索",
									);

									await router.invalidate();
								}
							} finally {
								setSaving(false);
							}
						}}
					>
						保存
					</Button>
				</ModalFooter>
			</Modal>
		</>
	);
}

export function SearchLists({
	lists,
	root,
}: {
	lists: Pick<List, "id" | "name">[];
	root: string | undefined;
}) {
	const [first, ...more] = lists;
	const link = (l: Pick<List, "id" | "name">) => (
		<TextLink
			key={l.id}
			className="max-w-24 truncate sm:max-w-40"
			title={l.name}
			render={<Link to="/lists/$listId" params={{ listId: l.id }} />}
		>
			{l.name}
		</TextLink>
	);
	return (
		<>
			{first && link(first)}
			{more.length > 0 && (
				<Popover
					trigger="click"
					placement="bottom"
					content={
						<ScrollArea
							className="max-h-48"
							contentClassName="flex flex-col gap-2"
						>
							{more.map(link)}
						</ScrollArea>
					}
				>
					<Button
						size="small"
						type="text"
						aria-label={`另有关联清单 ${more.length} 份`}
					>
						+{more.length}
					</Button>
				</Popover>
			)}
			<CollectToList people={[]} root={root} manage={Boolean(first)} />
		</>
	);
}
