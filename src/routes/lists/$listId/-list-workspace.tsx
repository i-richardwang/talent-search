import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	KanbanIcon,
	MoreHorizontalIcon,
	PencilLineIcon,
	SearchXIcon,
	TableIcon,
	UsersIcon,
	XIcon,
} from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { AssigneeChoices } from "#/components/assignee-choices";
import { BulkAssign } from "#/components/bulk-assign";
import {
	FOLLOW_FILTER_OPTIONS,
	FollowUpProgress,
	INTENT_FILTER_OPTIONS,
	MEMBER_STAGE_FILTER_OPTIONS,
	memberStageDotClass,
	OwnerFilter,
	QuickStagePopover,
	QuickStatusPopover,
	SelectFilter,
} from "#/components/candidate-status";
import { OwnerBadge } from "#/components/person-owner";
import { NewPersonTouch } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { applyList, ListEditor } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block, BlockLink } from "#/components/ui/block";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Divider } from "#/components/ui/divider";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "#/components/ui/dropdown-menu";
import { Empty } from "#/components/ui/empty";
import { FilterPills } from "#/components/ui/filter-pills";
import { Icon } from "#/components/ui/icon";
import { InlineEdit } from "#/components/ui/inline-edit";
import { Input } from "#/components/ui/input";
import { KanbanBoard, type KanbanColumnSpec } from "#/components/ui/kanban";
import { confirmModal, Modal, ModalBody } from "#/components/ui/modal";
import { Popover } from "#/components/ui/popover";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { TextLink } from "#/components/ui/text-link";
import { toast } from "#/components/ui/toast";
import { ToggleGroup } from "#/components/ui/toggle-group";
import {
	Toolbar,
	ToolbarButton,
	ToolbarSeparator,
} from "#/components/ui/toolbar";
import { Tooltip } from "#/components/ui/tooltip";
import { downloadRoster, EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { dots, localDate } from "#/lib/format";
import { orgName } from "#/lib/org";
import {
	LIST_STATUS_LABEL,
	type ListSort,
	MEMBER_STAGES,
	type MemberStage,
} from "#/lib/sourcing-list";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";
import { cn } from "#/lib/utils";
import {
	exportMembers,
	type loadListBoard,
	saveList,
} from "#/server/list-functions";
import {
	loadOwnerCandidates,
	loadPoolAssignees,
	setPersonOwner,
} from "#/server/talent-functions";
import {
	AdminPage,
	ListSurface,
	useSearchDraft,
} from "../../-components/admin-page";
import { PageHeader } from "../../-components/page-header";
import { TablePageLink, TablePager } from "../../-components/table-pager";

type Board = NonNullable<Awaited<ReturnType<typeof loadListBoard>>>;
type MemberRow = Board["table"]["rows"][number];

export type ListSearch = {
	q?: string;
	page?: number;
	type?: "在职员工" | "外部候选人";
	owner?: string;
	stage?: MemberStage;
	intent?: IntentFilter;
	follow?: FollowFilter;
	sort?: ListSort;
	view?: "board";
};

const LIST_SORT_OPTIONS: readonly (readonly [ListSort, string])[] = [
	["added", "按加入时间"],
	["follow", "跟进日从早到晚"],
	["recent", "联系日从新到旧"],
];

const VIEW_MODE_OPTIONS = [
	{ value: "table" as const, icon: TableIcon, title: "表格视图" },
	{ value: "board" as const, icon: KanbanIcon, title: "看板视图" },
];

const KANBAN_COLLAPSED_KEY = "list-kanban-hidden-collapsed";
const MEMBER_STAGE_SET = new Set<string>(MEMBER_STAGES);

function isMemberStage(value: string): value is MemberStage {
	return MEMBER_STAGE_SET.has(value);
}

function readHiddenColumns(storageKey: string): Record<string, boolean> {
	try {
		const raw = localStorage.getItem(storageKey);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return {};
		}
		const result: Record<string, boolean> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === "boolean") result[key] = value;
		}
		return result;
	} catch {
		return {};
	}
}

function StageDot({ className }: { className: string }) {
	return (
		<span
			aria-hidden="true"
			className={cn("inline-block size-2 shrink-0 rounded-full", className)}
		/>
	);
}

function MemberStatus({
	member,
	operate,
	today,
	onOpenFullTouch,
	onSaved,
}: {
	member: MemberRow;
	operate: boolean;
	today: string;
	onOpenFullTouch: () => void;
	onSaved: () => Promise<void> | void;
}) {
	if (member.talentType !== "外部候选人") {
		return (
			<Tag size="small" variant="filled">
				{dots("在职", member.level)}
			</Tag>
		);
	}
	return (
		<QuickStatusPopover
			canOperate={operate}
			intent={member.intent}
			nextFollowUpAt={member.follow}
			onOpenFullTouch={onOpenFullTouch}
			onSaved={onSaved}
			owner={{
				id: member.ownerId,
				name: member.ownerName,
				activeProtection: member.ownerProtected,
			}}
			personId={member.personId}
			today={today}
		/>
	);
}

function MemberActions({
	member,
	operate,
	canRemove,
	onRecordTouch,
	onRemove,
}: {
	member: MemberRow;
	operate: boolean;
	canRemove: boolean;
	onRecordTouch: () => void;
	onRemove: () => void;
}) {
	const showTouch = member.talentType === "外部候选人" && operate;
	if (!showTouch && !canRemove) return null;
	return (
		<>
			{showTouch && (
				<Button
					className="text-fg-secondary hover:text-fg"
					onClick={(e) => {
						e.stopPropagation();
						onRecordTouch();
					}}
					size="small"
					type="text"
				>
					登记联系
				</Button>
			)}
			{canRemove && (
				<DropdownMenuRoot>
					<DropdownMenuTrigger>
						<ActionIcon
							aria-label={`更多操作 · ${member.name}`}
							icon={MoreHorizontalIcon}
							onClick={(e) => e.stopPropagation()}
							size="small"
							title="更多操作"
						/>
					</DropdownMenuTrigger>
					<DropdownMenuPortal>
						<DropdownMenuPositioner align="end">
							<DropdownMenuPopup>
								{renderDropdownMenuItems([
									{
										key: "remove",
										label: "移出清单",
										danger: true,
										onClick: onRemove,
									},
								])}
							</DropdownMenuPopup>
						</DropdownMenuPositioner>
					</DropdownMenuPortal>
				</DropdownMenuRoot>
			)}
		</>
	);
}

export function ListWorkspace({
	boardLimit,
	boardTruncated,
	list,
	externalMembers,
	owners,
	table,
	external,
	search,
	today,
	children,
}: Board & {
	external: boolean;
	search: ListSearch;
	today?: string;
	children?: ReactNode;
}) {
	const navigate = useNavigate({ from: "/lists/$listId" });
	const currentDay = today ?? localDate(new Date());
	const canEditMembers = list.canEditMembers;
	const isShared = list.visibility === "org";
	const sharedOrgName = list.orgPath ? orgName(list.orgPath) : "";
	const internalMembers = list.members - externalMembers;
	const hasExternalMembers = external && externalMembers > 0;
	const hasBothTypes = hasExternalMembers && internalMembers > 0;
	const showTypePills = hasBothTypes || Boolean(search.type);
	const showExternalFilters =
		(hasExternalMembers ||
			Boolean(search.owner || search.intent || search.follow)) &&
		search.type !== "在职员工";
	const viewMode = search.view === "board" ? "board" : "table";
	const filter = {
		list: list.id,
		q: search.q ?? "",
		type: external ? search.type : undefined,
		owner: showExternalFilters ? search.owner : undefined,
		stage: search.stage,
		intent: showExternalFilters ? search.intent : undefined,
		follow: showExternalFilters ? search.follow : undefined,
		sort: external ? search.sort : undefined,
		today: currentDay,
	};
	const router = useRouter();
	const { operate, viewerId } = usePoolPermissions();
	const [q, setQ] = useSearchDraft(filter.q, list.id);
	const refresh = () => router.invalidate();
	// 勾选只在表格里、只选外部候选人，换筛选或翻页后清空
	const selectable =
		operate && Boolean(viewerId) && hasExternalMembers && viewMode === "table";
	const candidates = selectable
		? table.rows
				.filter((r) => r.talentType === "外部候选人")
				.map((r) => r.personId)
		: [];
	const selectionScope = `${list.id}:${JSON.stringify(search)}`;
	const [selection, setSelection] = useState({
		scope: selectionScope,
		ids: [] as string[],
	});
	const picked =
		selection.scope === selectionScope
			? candidates.filter((id) => selection.ids.includes(id))
			: [];
	const select = (ids: string[]) =>
		setSelection({ scope: selectionScope, ids });
	const [changing, setChanging] = useState(false);
	const [editing, setEditing] = useState(false);
	const [contact, setContact] = useState<{
		personId: string;
		name: string;
		ownerId: string | null;
		ownerName: string;
		ownerProtected: boolean;
	} | null>(null);

	// 看板列隐藏与岗位推进阶段乐观移动状态（按清单维度隔离并记忆列显隐偏好）
	const [optimisticStages, setOptimisticStages] = useState<
		Record<string, MemberStage>
	>({});
	const hiddenStorageKey = `list-stage-kanban-hidden:${list.id}`;
	const [manualHidden, setManualHidden] = useState<Record<string, boolean>>({});
	const [hiddenPanelCollapsed, setHiddenPanelCollapsed] = useState(true);

	useEffect(() => {
		setManualHidden(readHiddenColumns(hiddenStorageKey));
		try {
			const rawCollapsed = localStorage.getItem(KANBAN_COLLAPSED_KEY);
			if (rawCollapsed === "0") setHiddenPanelCollapsed(false);
			else if (rawCollapsed === "1") setHiddenPanelCollapsed(true);
		} catch {}
	}, [hiddenStorageKey]);

	const setColumnHidden = useCallback(
		(key: string, hidden: boolean) => {
			setManualHidden((prev) => {
				const next = { ...prev, [key]: hidden };
				try {
					localStorage.setItem(hiddenStorageKey, JSON.stringify(next));
				} catch {}
				return next;
			});
		},
		[hiddenStorageKey],
	);

	const toggleHiddenPanel = useCallback((collapsed: boolean) => {
		setHiddenPanelCollapsed(collapsed);
		try {
			localStorage.setItem(KANBAN_COLLAPSED_KEY, collapsed ? "1" : "0");
		} catch {}
	}, []);

	const updateSearch = useCallback(
		(patch: Partial<ListSearch>) => {
			void navigate({
				search: {
					...search,
					...patch,
					page: undefined,
				},
			});
		},
		[navigate, search],
	);

	async function saveMeta(patch: { name?: string; brief?: string }) {
		if (!list.isOwner) return;
		const nextName = (patch.name ?? list.name).trim();
		if (!nextName) return;
		const ok = await applyList({
			action: "edit",
			list: list.id,
			name: nextName,
			brief: patch.brief ?? list.brief,
			root: list.root,
		});
		if (ok) {
			toast.success("已更新清单信息");
			await refresh();
		}
	}

	async function toggleStatus() {
		if (!list.isOwner) return;
		setChanging(true);
		try {
			const status = list.status === "active" ? "archived" : "active";
			if (await applyList({ action: "status", list: list.id, status })) {
				toast.success(status === "archived" ? "已归档清单" : "已恢复清单");
				await refresh();
			}
		} finally {
			setChanging(false);
		}
	}

	async function exportRoster() {
		if (table.total > EXPORT_MAX) {
			toast.error(EXPORT_LIMIT_HINT);
			return;
		}
		try {
			const rows = await exportMembers({ data: filter });
			await downloadRoster(
				rows.map((r, i) => ({ ...r, rank: i + 1, evidence: [] })),
				[],
				false,
				list.name,
			);
			toast.success(`已导出 ${rows.length} 人的名单`);
		} catch (error) {
			toast.error(
				error instanceof Error && error.message === EXPORT_LIMIT_HINT
					? EXPORT_LIMIT_HINT
					: "导出失败，请刷新后重试",
			);
		}
	}

	function confirmDelete() {
		if (!list.isOwner) return;
		confirmModal({
			title: "删除这份清单？",
			content: "清单及其中的个人备注将被删除，人才档案仍可通过原资料来源查看。",
			okText: "删除",
			onOk: async () => {
				if (
					await applyList({
						action: "delete",
						list: list.id,
					})
				) {
					toast.success("已删除清单");
					await navigate({ to: "/lists" });
					await refresh();
				}
			},
		});
	}

	function confirmRemove(personId: string, name: string) {
		confirmModal({
			title: `移出「${name}」？`,
			content: "该成员在此清单中的备注也会删除。",
			okText: "移出",
			onOk: async () => {
				if (
					await applyList({
						action: "remove",
						list: list.id,
						person: personId,
					})
				) {
					toast.success("已移出清单");
					await refresh();
				}
			},
		});
	}

	async function changeStage(member: MemberRow, targetStage: MemberStage) {
		if (!canEditMembers) return;
		setOptimisticStages((prev) => ({
			...prev,
			[member.personId]: targetStage,
		}));
		try {
			await saveList({
				data: {
					action: "stage",
					list: list.id,
					person: member.personId,
					stage: targetStage,
				},
			});
			toast.success(`已将「${member.name}」移至「${targetStage}」`);
			await refresh();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "推进阶段更新失败");
		} finally {
			setOptimisticStages((prev) => {
				const next = { ...prev };
				delete next[member.personId];
				return next;
			});
		}
	}

	const link = (personId: string) => ({
		to: "/lists/$listId/$personId" as const,
		params: { listId: list.id, personId },
		search,
		resetScroll: false,
	});
	const filtered = Boolean(
		filter.q ||
			filter.type ||
			filter.owner ||
			filter.stage ||
			filter.intent ||
			filter.follow,
	);

	const memberTypeOptions = useMemo(
		() => [
			{ value: "全部" as const, label: "全部", count: list.members },
			{ value: "在职员工" as const, label: "在职员工", count: internalMembers },
			{
				value: "外部候选人" as const,
				label: "外部候选人",
				count: externalMembers,
			},
		],
		[list.members, internalMembers, externalMembers],
	);

	const progressSummary = [
		`共 ${list.members} 人`,
		...[
			[list.pending, "待评估"],
			[list.inProgress, "跟进中"],
			[list.advanced, "已推进"],
			[list.dueFollow, "待跟进"],
		].flatMap(([n, label]) => (n ? [`${n} ${label}`] : [])),
	].join(" · ");

	// 看板列模型：按岗位推进阶段（MEMBER_STAGES）构建横向泳道，所有成员均可跨列拖拽流转阶段
	const { kanbanColumns, hiddenColumnKeys } = useMemo<{
		kanbanColumns: KanbanColumnSpec<MemberRow>[];
		hiddenColumnKeys: string[];
	}>(() => {
		if (viewMode !== "board") {
			return { kanbanColumns: [], hiddenColumnKeys: [] };
		}

		const buckets = new Map<MemberStage, MemberRow[]>();
		for (const stage of MEMBER_STAGES) buckets.set(stage, []);
		for (const row of table.rows) {
			const effectiveStage = optimisticStages[row.personId] ?? row.stage;
			buckets.get(effectiveStage)?.push(row);
		}

		const stageColumns: KanbanColumnSpec<MemberRow>[] = MEMBER_STAGES.map(
			(stage) => ({
				key: stage,
				label: stage,
				indicator: <StageDot className={memberStageDotClass(stage)} />,
				items: buckets.get(stage) ?? [],
				droppable: canEditMembers,
				hideable: true,
				emptyText: canEditMembers ? "拖入成员至此阶段" : "暂无成员",
			}),
		);

		const hidden = stageColumns
			.filter((col) => {
				if (manualHidden[col.key] !== undefined) return manualHidden[col.key];
				return col.key === "暂不考虑" && col.items.length === 0;
			})
			.map((col) => col.key);

		return { kanbanColumns: stageColumns, hiddenColumnKeys: hidden };
	}, [viewMode, table.rows, optimisticStages, canEditMembers, manualHidden]);

	async function handleKanbanMove(
		member: MemberRow,
		_fromColumnKey: string,
		toColumnKey: string,
	) {
		if (!canEditMembers || !isMemberStage(toColumnKey)) return;
		await changeStage(member, toColumnKey);
	}

	const headerLeading = (
		<Breadcrumb
			className="ms-1.5"
			items={[
				{
					key: "lists",
					label: "寻访清单",
					render: (
						<Link
							search={list.status === "archived" ? { status: "archived" } : {}}
							to="/lists"
						/>
					),
				},
				{
					key: "current",
					label: (
						<span className="inline-flex min-w-0 items-center gap-2">
							<span className="truncate">{list.name}</span>
							{list.status === "archived" && (
								<Tag size="small">{LIST_STATUS_LABEL.archived}</Tag>
							)}
						</span>
					),
				},
			]}
		/>
	);

	const headerRight = (
		<div className="flex items-center gap-2">
			<Button disabled={!table.total} onClick={exportRoster} type="fill">
				导出 Excel
			</Button>
			{list.isOwner && list.turn && (
				<Tooltip title={list.title}>
					<Button
						render={<Link params={{ turnId: list.turn }} to="/s/$turnId" />}
						type="primary"
					>
						前往关联搜索
					</Button>
				</Tooltip>
			)}
			{list.isOwner && (
				<DropdownMenuRoot>
					<DropdownMenuTrigger>
						<ActionIcon
							disabled={changing}
							icon={MoreHorizontalIcon}
							size="header"
							title="更多清单操作"
						/>
					</DropdownMenuTrigger>
					<DropdownMenuPortal>
						<DropdownMenuPositioner align="end">
							<DropdownMenuPopup>
								{renderDropdownMenuItems([
									{
										key: "edit",
										label: "清单设置与关联搜索",
										onClick: () => setEditing(true),
									},
									{
										key: "status",
										label: list.status === "active" ? "归档清单" : "恢复清单",
										onClick: toggleStatus,
									},
									{ type: "divider" },
									{
										key: "delete",
										label: "删除清单",
										danger: true,
										onClick: confirmDelete,
									},
								])}
							</DropdownMenuPopup>
						</DropdownMenuPositioner>
					</DropdownMenuPortal>
				</DropdownMenuRoot>
			)}
		</div>
	);

	const sharedTagLabel = list.isOwner
		? sharedOrgName
			? `组织共享 · ${sharedOrgName}`
			: "组织共享"
		: [
				"组织共享",
				sharedOrgName,
				list.ownerName ? `由 ${list.ownerName} 创建` : "",
			]
				.filter(Boolean)
				.join(" · ");

	const headingBlock = (
		<header className="flex max-w-3xl flex-col gap-1.5">
			<div className="flex flex-wrap items-center gap-2">
				{list.isOwner ? (
					<InlineEdit
						ariaLabel="编辑清单名称"
						maxLength={80}
						onSave={(name) => saveMeta({ name })}
						size="large"
						textClassName="font-semibold text-xl text-fg"
						value={list.name}
					/>
				) : (
					<h1 className="font-semibold text-fg text-xl">{list.name}</h1>
				)}
				{isShared && (
					<Tag size="small" variant="filled">
						{sharedTagLabel}
					</Tag>
				)}
				<Text className="tabular-nums" size="xs" type="tertiary">
					{progressSummary}
				</Text>
			</div>
			{list.criteriaLabels.length > 0 && (
				<Text size="xs" type="secondary">
					搜索条件 · {list.criteriaLabels.join("、")}
				</Text>
			)}
			{list.isOwner ? (
				<InlineEdit
					allowEmpty
					ariaLabel="编辑岗位说明"
					maxLength={500}
					multiline
					onSave={(brief) => saveMeta({ brief })}
					placeholder="点击补充岗位说明、核心画像或寻访目标…"
					textClassName="text-sm text-fg-secondary"
					value={list.brief}
				/>
			) : (
				list.brief && <p className="text-fg-secondary text-sm">{list.brief}</p>
			)}
		</header>
	);

	const filterToolbar = (
		<div className="flex flex-wrap items-center gap-2">
			{showTypePills && (
				<FilterPills
					aria-label="成员类型"
					onChange={(v) => {
						const nextType =
							v === "外部候选人" || v === "在职员工" ? v : undefined;
						updateSearch({
							type: nextType,
							owner: nextType === "在职员工" ? undefined : search.owner,
							intent: nextType === "在职员工" ? undefined : search.intent,
							follow: nextType === "在职员工" ? undefined : search.follow,
						});
					}}
					options={memberTypeOptions}
					value={filter.type ?? "全部"}
				/>
			)}
			{showTypePills && (
				<span aria-hidden className="h-3.5 w-px bg-border-secondary" />
			)}
			<SelectFilter
				label="本清单阶段"
				value={search.stage ?? ""}
				options={MEMBER_STAGE_FILTER_OPTIONS}
				change={(v) => updateSearch({ stage: v || undefined })}
			/>
			{showExternalFilters && (
				<>
					<OwnerFilter
						value={search.owner}
						owners={owners}
						change={(owner) => updateSearch({ owner })}
					/>
					<SelectFilter
						label="求职意向"
						value={search.intent ?? ""}
						options={INTENT_FILTER_OPTIONS}
						change={(v) => updateSearch({ intent: v || undefined })}
					/>
					<SelectFilter
						label="跟进日期"
						value={search.follow ?? ""}
						options={FOLLOW_FILTER_OPTIONS}
						change={(v) => updateSearch({ follow: v || undefined })}
					/>
				</>
			)}
			<div className="ms-auto flex items-center gap-2">
				<SearchBar
					aria-label="搜索清单成员"
					expandable
					placeholder="姓名、公司、跟进人或备注"
					value={q}
					onChange={setQ}
					onSearch={(v) => updateSearch({ q: v || undefined })}
				/>
				{hasExternalMembers && (
					<SelectFilter
						label="排序"
						value={search.sort ?? "added"}
						options={LIST_SORT_OPTIONS}
						change={(v) =>
							updateSearch({ sort: v === "added" ? undefined : v })
						}
					/>
				)}
				<ToggleGroup
					aria-label="展示视图"
					onChange={(next) =>
						updateSearch({ view: next === "board" ? "board" : undefined })
					}
					options={VIEW_MODE_OPTIONS}
					size="middle"
					value={viewMode}
				/>
			</div>
		</div>
	);

	const emptyContent = filtered ? (
		<Empty
			action={
				<Button
					onClick={() =>
						void navigate({
							search: {
								sort: search.sort,
								view: search.view,
							},
						})
					}
				>
					清除筛选
				</Button>
			}
			icon={SearchXIcon}
			size="large"
			title="没有符合条件的清单成员"
		/>
	) : (
		<Empty
			icon={UsersIcon}
			size="large"
			title="清单里还没有成员"
			description="可从搜索结果、外部人才池或人员档案勾选加入此清单。"
		/>
	);

	const sharedOverlays = (
		<>
			{list.isOwner && (
				<ListEditor
					done={async () => {
						await refresh();
					}}
					list={list}
					onOpenChange={setEditing}
					open={editing}
				/>
			)}
			{contact && (
				<Modal
					open
					onCancel={() => setContact(null)}
					title={`登记联系 · ${contact.name}`}
				>
					<ModalBody>
						<NewPersonTouch
							onClose={() => setContact(null)}
							owner={{
								id: contact.ownerId,
								name: contact.ownerName,
								activeProtection: contact.ownerProtected,
							}}
							personId={contact.personId}
						/>
					</ModalBody>
				</Modal>
			)}
			{children}
		</>
	);

	// 看板视图：全宽、满高横向滚动布局，按岗位推进阶段（MEMBER_STAGES）排布
	if (viewMode === "board") {
		return (
			<>
				<PageHeader
					leadingAction={headerLeading}
					right={headerRight}
					title={null}
				/>
				<main
					className="flex min-h-0 flex-1 flex-col overflow-hidden"
					id="main"
					tabIndex={-1}
				>
					<div className="flex shrink-0 flex-col gap-4 px-6 pt-6 pb-4">
						{headingBlock}
						{filterToolbar}
						{boardTruncated && (
							<Text size="xs" type="secondary">
								共 {table.total} 人，看板显示前 {boardLimit}{" "}
								人，可切换表格查看全部成员。
							</Text>
						)}
					</div>
					{table.total > 0 ? (
						<KanbanBoard
							canDragItem={() => canEditMembers}
							canDropInColumn={(_item, targetKey) =>
								canEditMembers && isMemberStage(targetKey)
							}
							columns={kanbanColumns}
							getItemId={(item) => item.personId}
							hiddenCollapsed={hiddenPanelCollapsed}
							hiddenKeys={hiddenColumnKeys}
							onHideColumn={(key) => setColumnHidden(key, true)}
							onMoveItem={handleKanbanMove}
							onRestoreColumn={(key) => setColumnHidden(key, false)}
							onToggleHiddenCollapsed={toggleHiddenPanel}
							renderCard={(p) => {
								const isExternal = p.talentType === "外部候选人";
								const role = dots(p.dept || p.recentCompany, p.title);
								const openTouch = () =>
									setContact({
										personId: p.personId,
										name: p.name,
										ownerId: p.ownerId,
										ownerName: p.ownerName,
										ownerProtected: p.ownerProtected,
									});
								return (
									<Block clickable gap={8} padding={12} variant="borderless">
										<div className="flex items-start justify-between gap-2">
											<BlockLink
												className="min-w-0 truncate font-medium text-fg text-sm"
												render={
													<Link
														{...link(p.personId)}
														draggable={false}
														preload={false}
													/>
												}
											>
												{p.name}
											</BlockLink>
											<div className="relative z-raise flex shrink-0 items-center gap-1">
												<MemberStatus
													member={p}
													onOpenFullTouch={openTouch}
													onSaved={refresh}
													operate={operate}
													today={currentDay}
												/>
											</div>
										</div>
										{role && (
											<Text className="truncate" size="xs" type="secondary">
												{role}
											</Text>
										)}
										{isExternal && p.ownerId && (
											<OwnerBadge compact member={p} viewerId={viewerId} />
										)}
										{p.note && (
											<p className="line-clamp-2 text-fg-tertiary text-xs leading-relaxed">
												{p.note}
												{p.updatedByName && (
													<span className="ms-1 text-fg-quaternary">
														· {p.updatedByName}
													</span>
												)}
											</p>
										)}
										<div className="flex items-center justify-between gap-2 pt-0.5">
											{isExternal ? (
												<FollowUpProgress
													compact
													lastTouchedAt={p.touched}
													nextFollowUpAt={p.follow}
													today={currentDay}
												/>
											) : (
												<Text
													className="tabular-nums"
													size="xs"
													type="tertiary"
												>
													加入于 {p.added}
												</Text>
											)}
											<div className="relative z-raise flex items-center gap-0.5">
												<MemberActions
													canRemove={list.canRemoveMembers}
													member={p}
													onRecordTouch={openTouch}
													onRemove={() => confirmRemove(p.personId, p.name)}
													operate={operate}
												/>
											</div>
										</div>
									</Block>
								);
							}}
						/>
					) : (
						<div className="flex flex-1 items-center justify-center px-6 pb-16">
							{emptyContent}
						</div>
					)}
				</main>
				{sharedOverlays}
			</>
		);
	}

	return (
		<AdminPage leadingAction={headerLeading} right={headerRight} title={null}>
			{headingBlock}
			{filterToolbar}
			<ListSurface>
				{table.total ? (
					<Table narrow="cards">
						<TableHeader>
							<TableRow>
								{selectable && (
									<TableHead className="w-10">
										<Checkbox
											aria-label="选择本页外部候选人"
											checked={
												picked.length > 0 && picked.length === candidates.length
											}
											indeterminate={
												picked.length > 0 && picked.length < candidates.length
											}
											onChange={(checked) => select(checked ? candidates : [])}
										/>
									</TableHead>
								)}
								<TableHead className="w-[22%]">候选人</TableHead>
								<TableHead>本清单阶段</TableHead>
								<TableHead>求职意向</TableHead>
								{hasExternalMembers && <TableHead>跟进人</TableHead>}
								{hasExternalMembers && <TableHead>跟进进度</TableHead>}
								<TableHead className="w-[24%]">个人备注</TableHead>
								<TableHead>加入日期</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{table.rows.map((p) => {
								const isExternal = p.talentType === "外部候选人";
								const role = dots(p.dept || p.recentCompany, p.title);
								const effectiveStage = optimisticStages[p.personId] ?? p.stage;
								const openTouch = () =>
									setContact({
										personId: p.personId,
										name: p.name,
										ownerId: p.ownerId,
										ownerName: p.ownerName,
										ownerProtected: p.ownerProtected,
									});
								return (
									<TableRow
										data-state={
											picked.includes(p.personId) ? "selected" : undefined
										}
										key={p.personId}
										onActivate={() => void router.navigate(link(p.personId))}
									>
										{selectable && (
											<TableCell cellLabel="选择">
												{isExternal && (
													<Checkbox
														aria-label={`选择${p.name}`}
														checked={picked.includes(p.personId)}
														onChange={(checked) =>
															select(
																checked
																	? [...picked, p.personId]
																	: picked.filter((id) => id !== p.personId),
															)
														}
													/>
												)}
											</TableCell>
										)}
										<TableCell
											cellLabel="候选人"
											cellSlot="title"
											className="min-w-40"
										>
											<div className="flex flex-col gap-0.5">
												<TextLink
													render={
														<Link
															{...link(p.personId)}
															preload={false}
															tabIndex={-1}
														/>
													}
												>
													{p.name}
												</TextLink>
												{role && (
													<span className="truncate text-fg-secondary text-xs">
														{role}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell
											cellLabel="本清单阶段"
											className="whitespace-nowrap"
										>
											<QuickStagePopover
												disabled={!canEditMembers}
												onSelect={(next) => changeStage(p, next)}
												stage={effectiveStage}
											/>
										</TableCell>
										<TableCell
											cellLabel="求职意向"
											className="whitespace-nowrap"
										>
											<MemberStatus
												member={p}
												onOpenFullTouch={openTouch}
												onSaved={refresh}
												operate={operate}
												today={currentDay}
											/>
										</TableCell>
										{hasExternalMembers && (
											<TableCell
												cellLabel="跟进人"
												className="whitespace-nowrap"
											>
												{operate && viewerId && isExternal && !p.ownerId ? (
													<AssignOwner
														name={p.name}
														onAssigned={refresh}
														personId={p.personId}
														viewerId={viewerId}
													/>
												) : (
													<OwnerBadge member={p} viewerId={viewerId} />
												)}
											</TableCell>
										)}
										{hasExternalMembers && (
											<TableCell
												cellLabel="跟进进度"
												className="whitespace-nowrap"
											>
												{isExternal ? (
													<FollowUpProgress
														lastTouchedAt={p.touched}
														nextFollowUpAt={p.follow}
														today={currentDay}
													/>
												) : (
													<span className="text-fg-tertiary">—</span>
												)}
											</TableCell>
										)}
										<TableCell
											cellLabel="个人备注"
											title={
												p.updatedByName
													? `最近修改阶段或备注 · ${p.updatedByName}`
													: undefined
											}
										>
											<div className="flex flex-col gap-0.5">
												<MemberNote
													disabled={!canEditMembers}
													note={p.note}
													save={async (note) => {
														if (
															await applyList({
																action: "note",
																list: list.id,
																person: p.personId,
																note,
															})
														) {
															await refresh();
															toast.success("已保存个人备注");
															return true;
														}
														return false;
													}}
												/>
												{p.updatedByName && (
													<Text size="xs" type="tertiary">
														由 {p.updatedByName} 更新
													</Text>
												)}
											</div>
										</TableCell>
										<TableCell
											cellLabel="加入日期"
											className="whitespace-nowrap text-fg-tertiary text-xs tabular-nums"
										>
											{p.added}
										</TableCell>
										<TableCell
											cellLabel="操作"
											cellSlot="extra"
											className="whitespace-nowrap text-end"
										>
											<div className="inline-flex flex-nowrap items-center justify-end gap-1">
												<MemberActions
													canRemove={list.canRemoveMembers}
													member={p}
													onRecordTouch={openTouch}
													onRemove={() => confirmRemove(p.personId, p.name)}
													operate={operate}
												/>
											</div>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				) : (
					emptyContent
				)}
			</ListSurface>
			{table.pages > 1 && (
				<TablePager
					table={table}
					units={{ row: "人", total: "人" }}
					linkTo={(page, state) => (
						<TablePageLink
							to="/lists/$listId"
							params={{ listId: list.id }}
							search={{ ...search, page }}
							{...state}
						/>
					)}
				/>
			)}
			{picked.length > 0 && viewerId && (
				<div className="pointer-events-none sticky bottom-6 z-stick flex justify-center">
					<Toolbar
						aria-label="已选择的外部候选人"
						className="pointer-events-auto transition-[opacity,translate] duration-200 ease-out starting:translate-y-2 starting:opacity-0"
					>
						<Text aria-live="polite" className="me-2" weight="medium">
							已选 <span className="tabular-nums">{picked.length}</span> 人
						</Text>
						<BulkAssign
							assign={async (people, toUserId) => {
								const result = await setPersonOwner({
									data: { action: "assign", people, toUserId },
								});
								await refresh();
								return result;
							}}
							loadAssignees={() =>
								loadPoolAssignees({ data: { poolId: null } })
							}
							onAssigned={() => select([])}
							people={picked}
							viewerId={viewerId}
						/>
						<ToolbarSeparator />
						<ToolbarButton
							onClick={() => select([])}
							render={<ActionIcon icon={XIcon} size="small" title="清空已选" />}
						/>
					</Toolbar>
				</div>
			)}
			{sharedOverlays}
		</AdminPage>
	);
}

function MemberNote({
	note,
	disabled = false,
	save,
}: {
	note: string;
	disabled?: boolean;
	save: (note: string) => Promise<boolean>;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	async function submit() {
		if (saving || draft === null) return;
		if (draft === note) {
			setDraft(null);
			return;
		}
		setSaving(true);
		try {
			if (await save(draft)) setDraft(null);
		} finally {
			setSaving(false);
		}
	}
	if (disabled) {
		return (
			<span
				className={
					note
						? "block min-w-0 truncate text-fg text-xs"
						: "block min-w-0 truncate text-fg-tertiary text-xs"
				}
				title={note || undefined}
			>
				{note || "—"}
			</span>
		);
	}
	if (draft === null)
		return (
			<button
				className="focus-ring group/note -ms-2 flex h-6 w-full min-w-0 items-center justify-between gap-1.5 rounded-sm border border-transparent px-2 text-start text-xs transition-colors hover:bg-fill-tertiary"
				onClick={(e) => {
					e.stopPropagation();
					setDraft(note);
				}}
				type="button"
			>
				<span
					className={
						note
							? "min-w-0 truncate text-fg"
							: "min-w-0 truncate text-fg-tertiary"
					}
					title={note || undefined}
				>
					{note || "添加备注"}
				</span>
				<Icon
					className="shrink-0 text-fg-tertiary opacity-0 transition-opacity group-hover/note:opacity-100"
					icon={PencilLineIcon}
					size={12}
				/>
			</button>
		);
	return (
		<Input
			aria-label="个人备注"
			autoFocus
			className="-ms-2"
			size="small"
			maxLength={500}
			value={draft}
			readOnly={saving}
			onClick={(e) => e.stopPropagation()}
			onChange={(e) => setDraft(e.target.value)}
			onBlur={submit}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing || saving) return;
				if (e.key === "Escape") {
					e.stopPropagation();
					setDraft(null);
				}
				if (e.key === "Enter") {
					e.preventDefault();
					e.currentTarget.blur();
				}
			}}
		/>
	);
}

/** 没有跟进人的外部候选人：维护者在行内直接认领或分配给同组织同事。 */
function AssignOwner({
	personId,
	name,
	viewerId,
	onAssigned,
}: {
	personId: string;
	name: string;
	viewerId: string;
	onAssigned: () => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	async function assign(toUserId: string, done: string) {
		setBusy(true);
		try {
			const { updated } = await setPersonOwner({
				data: { action: "assign", people: [personId], toUserId },
			});
			if (!updated) throw new Error("对方看不到这位候选人，或已有同事在跟进");
			setOpen(false);
			toast.success(done);
			await onAssigned();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "跟进人未更新");
		} finally {
			setBusy(false);
		}
	}
	return (
		<Popover
			className="w-56 p-2.5"
			content={
				open && (
					<fieldset
						className="m-0 flex flex-col gap-1.5 border-0 p-0"
						onClick={(e) => e.stopPropagation()}
						onKeyDown={(e) => e.stopPropagation()}
					>
						<Button
							disabled={busy}
							onClick={() => assign(viewerId, `已由你负责跟进${name}`)}
							size="small"
							type="text"
						>
							由我负责
						</Button>
						<Divider />
						<Text size="xs" type="tertiary">
							分配给同事
						</Text>
						<AssigneeChoices
							disabled={busy}
							exclude={viewerId}
							load={() => loadOwnerCandidates({ data: { personId } })}
							onSelect={(c) => assign(c.id, `已分配给 ${c.name}`)}
						/>
					</fieldset>
				)
			}
			onOpenChange={setOpen}
			open={open}
			placement="bottomLeft"
			trigger="click"
		>
			<button
				aria-label={`为${name}分配跟进人`}
				className="focus-ring inline-flex cursor-pointer items-center rounded-xs border-0 bg-transparent p-0 text-fg-tertiary text-xs transition-colors hover:text-fg"
				onClick={(e) => e.stopPropagation()}
				title="点击认领或分配跟进人"
				type="button"
			>
				未分配 · 分配
			</button>
		</Popover>
	);
}
