import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	CalendarClockIcon,
	KanbanIcon,
	MoreHorizontalIcon,
	PencilLineIcon,
	SearchXIcon,
	TableIcon,
	UsersIcon,
} from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	FOLLOW_FILTER_OPTIONS,
	FollowUpProgress,
	INTENT_FILTER_OPTIONS,
	QuickStatusPopover,
	SelectFilter,
} from "#/components/candidate-status";
import { NewPersonTouch } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { applyList, ListEditor } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block, BlockLink } from "#/components/ui/block";
import { Breadcrumb } from "#/components/ui/breadcrumb";
import { Button } from "#/components/ui/button";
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
import { Tooltip } from "#/components/ui/tooltip";
import type { TouchIntent } from "#/ingestion/touch";
import { downloadRoster, EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { dots, localDate } from "#/lib/format";
import { LIST_STATUS_LABEL, type ListSort } from "#/lib/sourcing-list";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";
import { cn } from "#/lib/utils";
import { exportMembers, type loadListBoard } from "#/server/list-functions";
import { recordTouch } from "#/server/talent-functions";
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

type PipelineStage = {
	key: string;
	label: string;
	dotClass: string;
	targetIntent?: TouchIntent;
	defaultHiddenWhenEmpty?: boolean;
};

const PIPELINE_STAGES: readonly PipelineStage[] = [
	{ key: "未触达", label: "未触达", dotClass: "bg-fg-quaternary" },
	{
		key: "已联系未明确",
		label: "已联系未明确",
		dotClass: "bg-warning",
		defaultHiddenWhenEmpty: true,
	},
	{
		key: "开放可聊",
		label: "开放可聊",
		dotClass: "bg-success",
		targetIntent: "开放可聊",
	},
	{
		key: "积极看机会",
		label: "积极看机会",
		dotClass: "bg-success",
		targetIntent: "积极看机会",
	},
	{
		key: "推进中",
		label: "推进中",
		dotClass: "bg-info",
		targetIntent: "推进中",
	},
	{
		key: "暂不看机会",
		label: "暂不看机会",
		dotClass: "bg-fg-quaternary",
		targetIntent: "暂不看机会",
		defaultHiddenWhenEmpty: true,
	},
	{
		key: "暂不联系",
		label: "暂不联系",
		dotClass: "bg-fg-quaternary",
		targetIntent: "暂不联系",
		defaultHiddenWhenEmpty: true,
	},
];

const STAGE_BY_KEY = new Map(
	PIPELINE_STAGES.map((stage) => [stage.key, stage]),
);
const KANBAN_COLLAPSED_KEY = "list-kanban-hidden-collapsed";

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
	intent,
	operate,
	today,
	onOpenFullTouch,
	onSaved,
}: {
	member: MemberRow;
	intent?: string | null;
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
			intent={intent}
			nextFollowUpAt={member.follow}
			onOpenFullTouch={onOpenFullTouch}
			onSaved={onSaved}
			personId={member.personId}
			today={today}
		/>
	);
}

function MemberActions({
	member,
	operate,
	onRecordTouch,
	onRemove,
}: {
	member: MemberRow;
	operate: boolean;
	onRecordTouch: () => void;
	onRemove: () => void;
}) {
	return (
		<>
			{member.talentType === "外部候选人" && operate && (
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
		</>
	);
}

export function ListWorkspace({
	list,
	funnel,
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
	const hasExternalMembers = external && funnel.external > 0;
	const hasBothTypes = external && funnel.external > 0 && funnel.internal > 0;
	const showTypePills = hasBothTypes || Boolean(search.type);
	const showExternalFilters =
		(hasExternalMembers || Boolean(search.intent || search.follow)) &&
		search.type !== "在职员工";
	const viewMode = search.view === "board" ? "board" : "table";
	const filter = {
		list: list.id,
		q: search.q ?? "",
		type: external ? search.type : undefined,
		intent: showExternalFilters ? search.intent : undefined,
		follow: showExternalFilters ? search.follow : undefined,
		sort: external ? search.sort : undefined,
		today: currentDay,
	};
	const router = useRouter();
	const { operate } = usePoolPermissions();
	const [q, setQ] = useSearchDraft(filter.q, list.id);
	const refresh = () => router.invalidate();
	const [changing, setChanging] = useState(false);
	const [editing, setEditing] = useState(false);
	const [contact, setContact] = useState<{
		personId: string;
		name: string;
	} | null>(null);

	// 看板列隐藏与拖拽乐观移动状态（按清单维度隔离并记忆列显隐偏好）
	const [optimisticIntents, setOptimisticIntents] = useState<
		Record<string, TouchIntent>
	>({});
	const hiddenStorageKey = `list-kanban-hidden:${list.id}`;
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

	const link = (personId: string) => ({
		to: "/lists/$listId/$personId" as const,
		params: { listId: list.id, personId },
		search,
		resetScroll: false,
	});
	const filtered = Boolean(
		filter.q || filter.type || filter.intent || filter.follow,
	);

	const memberTypeOptions = useMemo(
		() => [
			{ value: "全部" as const, label: "全部", count: funnel.total },
			{ value: "在职员工" as const, label: "在职员工", count: funnel.internal },
			{
				value: "外部候选人" as const,
				label: "外部候选人",
				count: funnel.external,
			},
		],
		[funnel.total, funnel.internal, funnel.external],
	);

	const progressSummary = useMemo(() => {
		const parts: string[] = [`共 ${funnel.total} 人`];
		const inProgress = funnel.byIntent.推进中 ?? 0;
		const activeLooking =
			(funnel.byIntent.积极看机会 ?? 0) + (funnel.byIntent.开放可聊 ?? 0);
		if (hasExternalMembers && inProgress > 0) {
			parts.push(`${inProgress} 推进中`);
		}
		if (hasExternalMembers && activeLooking > 0) {
			parts.push(`${activeLooking} 意向开放`);
		}
		return parts.join(" · ");
	}, [funnel.total, funnel.byIntent, hasExternalMembers]);

	// 看板列模型：按求职阶段构建横向泳道，支持拖拽流转状态与列显隐
	const { kanbanColumns, hiddenColumnKeys } = useMemo<{
		kanbanColumns: KanbanColumnSpec<MemberRow>[];
		hiddenColumnKeys: string[];
	}>(() => {
		if (viewMode !== "board") {
			return { kanbanColumns: [], hiddenColumnKeys: [] };
		}

		// 纯内部员工权限：按部门构建多列看板
		if (!external) {
			const byDept = new Map<string, MemberRow[]>();
			for (const row of table.rows) {
				const dept = row.dept || "其他部门";
				const current = byDept.get(dept) ?? [];
				current.push(row);
				byDept.set(dept, current);
			}
			const cols: KanbanColumnSpec<MemberRow>[] = Array.from(
				byDept.entries(),
			).map(([dept, items]) => ({
				key: dept,
				label: dept,
				indicator: <StageDot className="bg-fg-tertiary" />,
				items,
				droppable: false,
				hideable: true,
			}));
			const hidden = cols
				.filter((col) => manualHidden[col.key] === true)
				.map((col) => col.key);
			return { kanbanColumns: cols, hiddenColumnKeys: hidden };
		}

		const buckets = new Map<string, MemberRow[]>();
		for (const row of table.rows) {
			const effectiveIntent =
				row.talentType === "在职员工"
					? "__internal__"
					: (optimisticIntents[row.personId] ?? row.intent ?? "未触达");
			const current = buckets.get(effectiveIntent) ?? [];
			current.push(row);
			buckets.set(effectiveIntent, current);
		}

		const internalMembers = buckets.get("__internal__") ?? [];
		const internalColumn: KanbanColumnSpec<MemberRow> | null =
			internalMembers.length > 0
				? {
						key: "__internal__",
						label: "在职员工",
						indicator: <StageDot className="bg-fg-secondary" />,
						items: internalMembers,
						droppable: false,
						hideable: true,
					}
				: null;

		const pipelineColumns: KanbanColumnSpec<MemberRow>[] = PIPELINE_STAGES.map(
			(stage) => ({
				key: stage.key,
				label: stage.label,
				indicator: <StageDot className={stage.dotClass} />,
				items: buckets.get(stage.key) ?? [],
				droppable: operate && Boolean(stage.targetIntent),
				hideable: true,
				emptyText:
					operate && stage.targetIntent ? "拖入候选人至此阶段" : "暂无成员",
			}),
		);

		// 清单仅含在职员工时把「在职员工」列排在最前，便于首屏直接看卡
		const orderedColumns = internalColumn
			? funnel.external === 0
				? [internalColumn, ...pipelineColumns]
				: [...pipelineColumns, internalColumn]
			: pipelineColumns;

		const hidden = orderedColumns
			.filter((col) => {
				if (manualHidden[col.key] !== undefined) return manualHidden[col.key];
				const spec = STAGE_BY_KEY.get(col.key);
				return Boolean(spec?.defaultHiddenWhenEmpty && col.items.length === 0);
			})
			.map((col) => col.key);

		return { kanbanColumns: orderedColumns, hiddenColumnKeys: hidden };
	}, [
		viewMode,
		external,
		table.rows,
		optimisticIntents,
		operate,
		funnel.external,
		manualHidden,
	]);

	async function handleKanbanMove(
		member: MemberRow,
		_fromColumnKey: string,
		toColumnKey: string,
	) {
		if (!operate || member.talentType !== "外部候选人") return;
		const targetIntent = STAGE_BY_KEY.get(toColumnKey)?.targetIntent;
		if (!targetIntent) return;

		setOptimisticIntents((prev) => ({
			...prev,
			[member.personId]: targetIntent,
		}));
		try {
			await recordTouch({
				data: {
					person: member.personId,
					touch: {
						touched: currentDay,
						intent: targetIntent,
						nextFollowUp: member.follow || null,
						notes: "",
					},
				},
			});
			toast.success(`已将「${member.name}」更新为「${targetIntent}」`);
			await refresh();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "状态更新失败");
		} finally {
			setOptimisticIntents((prev) => {
				const next = { ...prev };
				delete next[member.personId];
				return next;
			});
		}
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
			{list.turn && (
				<Tooltip title={list.title}>
					<Button
						render={<Link params={{ turnId: list.turn }} to="/s/$turnId" />}
						type="primary"
					>
						前往关联搜索
					</Button>
				</Tooltip>
			)}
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
		</div>
	);

	const headingBlock = (
		<header className="flex max-w-3xl flex-col gap-1">
			<div className="flex flex-wrap items-center gap-2">
				<InlineEdit
					ariaLabel="编辑清单名称"
					maxLength={80}
					onSave={(name) => saveMeta({ name })}
					size="large"
					textClassName="font-semibold text-xl text-fg"
					value={list.name}
				/>
				<Text className="tabular-nums" size="xs" type="tertiary">
					{progressSummary}
				</Text>
			</div>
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
							intent: nextType === "在职员工" ? undefined : search.intent,
							follow: nextType === "在职员工" ? undefined : search.follow,
						});
					}}
					options={memberTypeOptions}
					value={filter.type ?? "全部"}
				/>
			)}
			{showExternalFilters && (
				<>
					{showTypePills && (
						<span aria-hidden className="h-3.5 w-px bg-border-secondary" />
					)}
					<SelectFilter
						label="求职状态"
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
					{funnel.dueFollow > 0 && (
						<button
							aria-pressed={search.follow === "due"}
							className={cn(
								"focus-ring inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 text-xs leading-none transition-colors",
								search.follow === "due"
									? "bg-warning-fill-tertiary font-medium text-warning"
									: "bg-transparent text-fg-secondary hover:bg-fill-tertiary hover:text-fg",
							)}
							onClick={() =>
								updateSearch({
									follow: search.follow === "due" ? undefined : "due",
								})
							}
							type="button"
						>
							<Icon
								className="text-warning"
								icon={CalendarClockIcon}
								size={12}
							/>
							<span>待跟进</span>
							<span className="tabular-nums">{funnel.dueFollow}</span>
						</button>
					)}
				</>
			)}
			{!showTypePills && !showExternalFilters && (
				<Text className="tabular-nums" size="xs" type="tertiary">
					{filtered ? `筛选出 ${table.total} 人` : `全部 ${funnel.total} 人`}
				</Text>
			)}
			<div className="ms-auto flex items-center gap-2">
				<SearchBar
					aria-label="搜索清单成员"
					expandable
					placeholder="姓名、公司或备注"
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
			<ListEditor
				done={async () => {
					await refresh();
				}}
				list={list}
				onOpenChange={setEditing}
				open={editing}
			/>
			{contact && (
				<Modal
					open
					onCancel={() => setContact(null)}
					title={`登记联系 · ${contact.name}`}
				>
					<ModalBody>
						<NewPersonTouch
							onClose={() => setContact(null)}
							personId={contact.personId}
						/>
					</ModalBody>
				</Modal>
			)}
			{children}
		</>
	);

	// 看板视图：全宽、满高横向滚动布局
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
					</div>
					{table.total > 0 ? (
						<KanbanBoard
							canDragItem={(item) =>
								operate && item.talentType === "外部候选人"
							}
							canDropInColumn={(item, targetKey) =>
								operate &&
								item.talentType === "外部候选人" &&
								Boolean(STAGE_BY_KEY.get(targetKey)?.targetIntent)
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
								const effectiveIntent =
									optimisticIntents[p.personId] ?? p.intent;
								const openTouch = () =>
									setContact({ personId: p.personId, name: p.name });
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
													intent={effectiveIntent}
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
										{p.note && (
											<p className="line-clamp-2 text-fg-tertiary text-xs leading-relaxed">
												{p.note}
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
								<TableHead className="w-[26%]">候选人</TableHead>
								<TableHead>状态</TableHead>
								{hasExternalMembers && <TableHead>跟进进度</TableHead>}
								<TableHead className="w-[30%]">个人备注</TableHead>
								<TableHead>加入日期</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{table.rows.map((p) => {
								const isExternal = p.talentType === "外部候选人";
								const role = dots(p.dept || p.recentCompany, p.title);
								return (
									<TableRow
										key={p.personId}
										onActivate={() => void router.navigate(link(p.personId))}
									>
										<TableCell
											cellLabel="候选人"
											cellSlot="title"
											className="min-w-44"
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
										<TableCell cellLabel="状态" className="whitespace-nowrap">
											<MemberStatus
												intent={p.intent}
												member={p}
												onOpenFullTouch={() =>
													setContact({
														personId: p.personId,
														name: p.name,
													})
												}
												onSaved={refresh}
												operate={operate}
												today={currentDay}
											/>
										</TableCell>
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
										<TableCell cellLabel="个人备注">
											<MemberNote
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
													member={p}
													onRecordTouch={() =>
														setContact({
															personId: p.personId,
															name: p.name,
														})
													}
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
			{sharedOverlays}
		</AdminPage>
	);
}

function MemberNote({
	note,
	save,
}: {
	note: string;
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
