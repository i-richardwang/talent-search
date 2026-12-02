import {
	Link,
	useLoaderData,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import {
	CalendarClockIcon,
	ChevronDownIcon,
	CircleAlertIcon,
	CircleCheckIcon,
	FileUpIcon,
	FolderInputIcon,
	FolderOpenIcon,
	ListPlusIcon,
	LoaderCircleIcon,
	PlusIcon,
	RotateCwIcon,
	SearchXIcon,
	Settings2Icon,
	UploadIcon,
	UserRoundIcon,
	UsersIcon,
	XIcon,
} from "lucide-react";
import {
	type DragEvent,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
} from "react";
import { AddToPool } from "#/components/add-to-pool";
import {
	FOLLOW_FILTER_OPTIONS,
	FollowUpProgress,
	INTENT_FILTER_OPTIONS,
	QuickStatusPopover,
	SelectFilter,
} from "#/components/candidate-status";
import { TouchForm } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { ResumeUpload } from "#/components/resume-upload";
import { CollectToList } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeader, NavHeaderTitle } from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Divider } from "#/components/ui/divider";
import { DraggablePanel } from "#/components/ui/draggable-panel";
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
import { FloatingPanel } from "#/components/ui/floating-panel";
import { Icon } from "#/components/ui/icon";
import { Input } from "#/components/ui/input";
import { Modal, ModalBody } from "#/components/ui/modal";
import { NavItem } from "#/components/ui/nav-item";
import { Popover } from "#/components/ui/popover";
import { Progress } from "#/components/ui/progress";
import { ScrollArea } from "#/components/ui/scroll-area";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tag, type TagColor } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { TextLink } from "#/components/ui/text-link";
import { toast } from "#/components/ui/toast";
import {
	Toolbar,
	ToolbarButton,
	ToolbarSeparator,
} from "#/components/ui/toolbar";
import { Tooltip } from "#/components/ui/tooltip";
import type { Decision } from "#/ingestion/decision";
import type { Touch } from "#/ingestion/touch";
import { dots, localDate } from "#/lib/format";
import { type OrgNode, orgLabel } from "#/lib/org";
import { selectTalentPool } from "#/lib/talent-pool";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
import { PageHeader } from "#/routes/-components/page-header";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { poll } from "#/routes/-lib/poll";
import { useStoredWidth } from "#/routes/-lib/stored";
import type { loadPoolBoard } from "#/server/talent-functions";
import type { PoolSummary } from "#/server/talent-pools";
import { PoolSettings } from "./-pool-settings";
import { poolSearch } from "./-search";

type Board = Awaited<ReturnType<typeof loadPoolBoard>>;

/** 人才池页面的全部读写动作，由路由接线，设计系统可传样例桩实现完整交互。 */
export type PoolActions = {
	draftTouch: (person: string, text: string, today: string) => Promise<Touch>;
	recordTouch: (person: string, touch: Touch) => Promise<void>;
	decide: (id: string, choice: Decision | "retry") => Promise<void>;
	upload: (poolId: string, file: File, touch: Touch | null) => Promise<void>;
	savePool: (input: {
		id?: string;
		name: string;
		org: string | null;
	}) => Promise<void>;
	orgs: () => Promise<OrgNode[]>;
	loadAssignees?: (
		poolId?: string | null,
	) => Promise<{ id: string; name: string }[]>;
	assignOwners?: (
		people: string[],
		toUserId: string | null,
	) => Promise<{ updated: number; skipped: number }>;
	refresh: () => Promise<void> | void;
};

const IMPORT_STATUS: Record<string, [string, TagColor | undefined]> = {
	queued: ["等待解析", undefined],
	processing: ["正在解析", "info"],
	review: ["待确认", "warning"],
	added: ["已入池", "success"],
	duplicate: ["已存在", "success"],
	cancelled: ["已放弃", undefined],
	failed: ["解析未完成", "error"],
};

const OWNER_SELECT_OPTIONS: readonly (readonly [string, string])[] = [
	["", "全部跟进人"],
	["mine", "我负责的"],
	["unassigned", "未分配"],
];

const READONLY_OWNER_SELECT_OPTIONS: readonly (readonly [string, string])[] = [
	["", "全部跟进人"],
	["unassigned", "未分配"],
];

const IMPORT_FILTER_OPTIONS = [
	{ value: "all", label: "全部导入" },
	{ value: "pending", label: "待确认" },
] as const;

const MAX_PDF_BYTES = 20 * 1024 * 1024;
const POOL_NAV_BOUNDS = { fallback: 204, max: 280, min: 184 } as const;

function reviewable(status: string) {
	return status === "review" || status === "failed";
}

function showError(error: unknown) {
	toast.error(error instanceof Error ? error.message : "操作未完成");
}

type PoolDialog =
	| {
			kind: "contact";
			person: string;
			name: string;
			ownerId: string | null;
			ownerName: string;
			ownerProtected: boolean;
	  }
	| { kind: "upload"; pool: PoolSummary }
	| { kind: "settings"; pool: PoolSummary | undefined };

type UploadQueueItem = {
	id: string;
	name: string;
	poolId: string;
	poolName: string;
	status: "uploading" | "done" | "error";
	error?: string;
};

export function PoolBoard({
	board,
	actions,
	pending = false,
	target,
	today,
	children,
}: {
	board: Board;
	actions: PoolActions;
	pending?: boolean;
	target?: ReturnType<typeof poolSearch>;
	today?: string;
	children?: ReactNode;
}) {
	const { user } = useLoaderData({ from: "__root__" });
	const { operate, viewerId } = usePoolPermissions();
	const currentUserId = viewerId ?? user?.id ?? null;
	const router = useRouter();
	const navigate = useNavigate({ from: "/pools" });
	const { counts, list, q } = board;
	const currentDay = today ?? localDate(new Date());
	const selected = board.pools.find((pool) => pool.id === board.selected);
	const activePool = target?.all
		? undefined
		: target
			? selectTalentPool(board.pools, target.poolId)
			: selected;
	const activeTab = target ? (target.tab ?? "members") : list.tab;
	const poolId = activePool?.id;
	const page = target ? (target.page ?? 1) : list.table.page;
	const query = target?.q ?? q;
	const { owner, intent, follow, sort, pendingOnly } = target ?? {};
	const isDueView =
		activeTab === "members" &&
		!activePool &&
		Boolean(owner === "mine" && follow === "due");
	const isAllMembersView = activeTab === "members" && !activePool && !isDueView;
	const isImportsView = activeTab === "imports";

	const [needle, setNeedle] = useSearchDraft(
		query,
		`${poolId ?? ""}:${activeTab}`,
	);
	const empty = list.table.rows.length === 0;
	const filtered = Boolean(q || owner || intent || follow || pendingOnly);
	const uploadInHeader = board.pools.length > 0 && (!empty || filtered);

	const scope = useMemo(
		() => ({
			poolId,
			activeTab,
			page,
			query,

			owner,
			intent,
			follow,
			sort,
			pendingOnly,
		}),
		[
			poolId,
			activeTab,
			page,
			query,

			owner,
			intent,
			follow,
			sort,
			pendingOnly,
		],
	);
	const [selection, setSelection] = useState<{
		scope: typeof scope;
		ids: string[];
	}>({
		scope,
		ids: [],
	});
	const selectedIds = selection.scope === scope ? selection.ids : [];
	const candidates =
		list.tab === "members"
			? list.table.rows
					.filter((r) => r.talentType === "外部候选人")
					.map((r) => r.personId)
			: [];
	const picked = candidates.filter((id) => selectedIds.includes(id));
	const select = (ids: string[]) => setSelection({ scope, ids });
	const [dialog, setDialog] = useState<PoolDialog | null>(null);
	const [bulkOwnerOpen, setBulkOwnerOpen] = useState(false);
	const [bulkOwnerBusy, setBulkOwnerBusy] = useState(false);
	const [bulkAssignees, setBulkAssignees] = useState<
		{ id: string; name: string }[] | null
	>(null);
	const [bulkAssigneesLoading, setBulkAssigneesLoading] = useState(false);
	const [bulkAssigneeQuery, setBulkAssigneeQuery] = useState("");
	const [navWidth, setNavWidth] = useStoredWidth(
		"pool-nav-width",
		POOL_NAV_BOUNDS,
	);

	// 整页拖拽上传与右下角非阻塞上传队列
	const dragDepth = useRef(0);
	const [draggingFile, setDraggingFile] = useState(false);
	const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
	const [queueCollapsed, setQueueCollapsed] = useState(false);

	function search(
		pool: string | undefined,
		tab: "members" | "imports",
		page = 1,
		term = q,
	) {
		return poolSearch({
			...(tab === "imports"
				? { pendingOnly }
				: {
						owner,
						intent,
						follow,
						sort,
					}),
			all: pool ? undefined : true,
			page,
			poolId: pool,
			q: term,
			tab,
		});
	}

	const importing = list.tab === "imports" && list.hasActiveImports;
	const refreshImports = useEffectEvent(actions.refresh);

	useEffect(() => {
		if (!importing || pending) return;
		return poll(2000, async () => {
			await refreshImports();
			return true;
		});
	}, [importing, pending]);

	async function enqueueDroppedFiles(rawFiles: File[]) {
		const targetPool = activePool ?? board.pools[0];
		if (!targetPool || !operate) return;
		const pdfs = rawFiles.filter(
			(file) =>
				file.type === "application/pdf" ||
				file.name.toLowerCase().endsWith(".pdf"),
		);
		if (!pdfs.length) {
			toast.error("请拖入 PDF 格式的简历文件");
			return;
		}
		const batch: UploadQueueItem[] = pdfs.map((file) => ({
			id: crypto.randomUUID(),
			name: file.name,
			poolId: targetPool.id,
			poolName: targetPool.name,
			status: file.size > MAX_PDF_BYTES ? "error" : "uploading",
			error: file.size > MAX_PDF_BYTES ? "超过 20 MB 限制" : undefined,
		}));
		setUploadQueue((prev) => [...batch, ...prev]);
		setQueueCollapsed(false);

		let succeeded = 0;
		for (let i = 0; i < pdfs.length; i++) {
			const file = pdfs[i];
			const entry = batch[i];
			if (!file || !entry || entry.status === "error") continue;
			try {
				await actions.upload(targetPool.id, file, null);
				succeeded++;
				setUploadQueue((prev) =>
					prev.map((item) =>
						item.id === entry.id ? { ...item, status: "done" } : item,
					),
				);
			} catch (error) {
				setUploadQueue((prev) =>
					prev.map((item) =>
						item.id === entry.id
							? {
									...item,
									status: "error",
									error: error instanceof Error ? error.message : "上传失败",
								}
							: item,
					),
				);
			}
		}
		if (succeeded > 0) {
			toast.success(`${succeeded} 份简历已提交解析`);
			await actions.refresh();
		}
	}

	function handleDragEnter(e: DragEvent<HTMLElement>) {
		if (!operate || !board.pools.length) return;
		if (!e.dataTransfer.types.includes("Files")) return;
		e.preventDefault();
		dragDepth.current += 1;
		setDraggingFile(true);
	}

	function handleDragOver(e: DragEvent<HTMLElement>) {
		if (!operate || !board.pools.length) return;
		if (!e.dataTransfer.types.includes("Files")) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = "copy";
	}

	function handleDragLeave(e: DragEvent<HTMLElement>) {
		if (!operate || !board.pools.length) return;
		e.preventDefault();
		dragDepth.current = Math.max(0, dragDepth.current - 1);
		if (dragDepth.current === 0) setDraggingFile(false);
	}

	function handleDrop(e: DragEvent<HTMLElement>) {
		if (!operate || !board.pools.length) return;
		e.preventDefault();
		dragDepth.current = 0;
		setDraggingFile(false);
		const dropped = Array.from(e.dataTransfer.files);
		if (dropped.length) void enqueueDroppedFiles(dropped);
	}

	async function showImports(targetPoolId: string) {
		const alreadyShowingImports =
			board.selected === targetPoolId &&
			list.tab === "imports" &&
			list.table.page === 1 &&
			!pendingOnly &&
			!q;
		try {
			if (alreadyShowingImports) await actions.refresh();
			else
				await navigate({
					search: poolSearch({ poolId: targetPoolId, tab: "imports" }),
				});
		} catch (error) {
			showError(error);
		}
	}

	function filter(next: Record<string, unknown>) {
		void navigate({ search: poolSearch({ ...target, ...next, page: 1 }) });
	}

	function openUpload() {
		const pool = selected ?? board.pools[0];
		if (pool) setDialog({ kind: "upload", pool });
	}

	const viewTitle = isImportsView
		? activePool
			? `${activePool.name} · 导入与确认`
			: "导入与确认"
		: isDueView
			? "待我跟进"
			: (activePool?.name ?? "全部外部候选人");

	const uploadingCount = uploadQueue.filter(
		(item) => item.status === "uploading",
	).length;
	const doneCount = uploadQueue.filter((item) => item.status === "done").length;

	const mobileSwitcher = (
		<div className="flex min-w-0 items-center md:hidden">
			<DropdownMenuRoot>
				<DropdownMenuTrigger>
					<Button
						className="font-medium text-fg"
						disabled={board.pools.length === 0}
						icon={FolderOpenIcon}
						type="text"
					>
						<span className="truncate">{viewTitle}</span>
						<Icon
							className="text-fg-tertiary"
							icon={ChevronDownIcon}
							size={14}
						/>
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuPortal>
					<DropdownMenuPositioner align="start">
						<DropdownMenuPopup className="max-w-80">
							{renderDropdownMenuItems([
								{
									key: "all-members",
									label: `全部外部候选人 (${counts.totalMembers})`,
									onClick: () =>
										void navigate({
											search: poolSearch({ all: true, tab: "members" }),
										}),
								},
								...(operate
									? [
											{
												key: "due-follow",
												label: `待我跟进 (${counts.dueFollow})`,
												onClick: () =>
													void navigate({
														search: poolSearch({
															all: true,
															owner: "mine",
															follow: "due",
														}),
													}),
											},
											{
												key: "imports",
												label: `导入与确认 (${counts.pendingImports})`,
												onClick: () =>
													void navigate({
														search: poolSearch({ all: true, tab: "imports" }),
													}),
											},
										]
									: []),
								{ type: "divider" },
								...board.pools.map((p) => ({
									key: p.id,
									label: `${p.name} (${p.members})`,
									onClick: () =>
										void navigate({
											search: poolSearch({ poolId: p.id, tab: "members" }),
										}),
								})),
							])}
						</DropdownMenuPopup>
					</DropdownMenuPositioner>
				</DropdownMenuPortal>
			</DropdownMenuRoot>
		</div>
	);

	const desktopHeading = (
		<div className="hidden min-w-0 items-center gap-2 md:flex">
			<h1 className="truncate font-semibold text-base text-fg">{viewTitle}</h1>
			{activePool?.org_path && (
				<Tag size="small">{orgLabel(activePool.org_path)}</Tag>
			)}
		</div>
	);

	const headerRight = (
		<div className="flex items-center gap-2">
			{selected && !isImportsView && (
				<Button
					render={<Link search={{ pool: selected.name }} to="/" />}
					type="fill"
				>
					在此池中搜人
				</Button>
			)}
			{user?.admin && (
				<ActionIcon
					aria-label="管理人才池"
					disabled={pending}
					icon={Settings2Icon}
					onClick={() => setDialog({ kind: "settings", pool: selected })}
					size="header"
					title="管理人才池"
				/>
			)}
			{operate && uploadInHeader && (
				<Button
					disabled={pending}
					icon={UploadIcon}
					onClick={openUpload}
					type="primary"
				>
					上传简历
				</Button>
			)}
		</div>
	);

	async function openBulkAssign(next: boolean) {
		setBulkOwnerOpen(next);
		if (!next) {
			setBulkAssigneeQuery("");
			return;
		}
		if (!actions.loadAssignees) return;
		setBulkAssigneesLoading(true);
		try {
			setBulkAssignees(await actions.loadAssignees(activePool?.id ?? null));
		} catch (error) {
			showError(error);
			setBulkOwnerOpen(false);
		} finally {
			setBulkAssigneesLoading(false);
		}
	}

	async function runBulkAssign(toUserId: string | null, label: string) {
		if (!actions.assignOwners || !picked.length || bulkOwnerBusy) return;
		setBulkOwnerBusy(true);
		try {
			const res = await actions.assignOwners(picked, toUserId);
			setBulkOwnerOpen(false);
			select([]);
			toast.success(
				res.skipped > 0
					? `${label}：已更新 ${res.updated} 人，跳过 ${res.skipped} 人（近期保护期或不可见）`
					: `${label}：已更新 ${res.updated} 人`,
			);
		} catch (error) {
			showError(error);
		} finally {
			setBulkOwnerBusy(false);
		}
	}

	const colleagueOwners = useMemo(
		() =>
			board.owners.filter(
				(o) => !(operate && currentUserId && o.id === currentUserId),
			),
		[board.owners, operate, currentUserId],
	);
	const selectableAssignees = useMemo(() => {
		const source = bulkAssignees ?? colleagueOwners;
		const needle = bulkAssigneeQuery.trim().toLowerCase();
		return source.filter(
			(a) =>
				a.id !== currentUserId &&
				(!needle || a.name.toLowerCase().includes(needle)),
		);
	}, [bulkAssignees, colleagueOwners, currentUserId, bulkAssigneeQuery]);

	return (
		<section
			aria-label="外部人才池工作区"
			className="relative flex min-h-0 flex-1 overflow-hidden bg-container"
			onDragEnter={handleDragEnter}
			onDragLeave={handleDragLeave}
			onDragOver={handleDragOver}
			onDrop={handleDrop}
		>
			{/* 左侧可拖拽人才池目录子栏：复用 DraggablePanel 与 NavHeader 与主外壳对齐 */}
			<div className="hidden h-full shrink-0 md:flex">
				<DraggablePanel
					aria-label="人才池目录"
					className="h-full bg-container-secondary"
					classNames={{ content: "overflow-hidden" }}
					defaultSize={POOL_NAV_BOUNDS.fallback}
					expand
					maxWidth={POOL_NAV_BOUNDS.max}
					minWidth={POOL_NAV_BOUNDS.min}
					onSizeChange={setNavWidth}
					placement="left"
					showHandleWideArea={false}
					size={navWidth}
				>
					<NavHeader
						left={<NavHeaderTitle as="h2">外部人才池</NavHeaderTitle>}
						right={
							user?.admin && (
								<ActionIcon
									icon={PlusIcon}
									onClick={() =>
										setDialog({ kind: "settings", pool: undefined })
									}
									size="header"
									title="新建人才池"
								/>
							)
						}
					/>
					<ScrollArea
						className="min-h-0 flex-1"
						contentClassName="flex flex-col gap-0.5 px-2 pb-2"
						scrollFade
					>
						<NavItem
							active={isAllMembersView}
							extra={
								<span className="text-fg-tertiary text-xs tabular-nums">
									{counts.totalMembers}
								</span>
							}
							icon={UsersIcon}
							onClick={() =>
								void navigate({
									search: poolSearch({ all: true, tab: "members" }),
								})
							}
							render={<button type="button" />}
						>
							全部候选人
						</NavItem>
						{operate && (
							<>
								<NavItem
									active={isDueView}
									extra={
										counts.dueFollow > 0 ? (
											<Tag color="warning" size="small">
												{counts.dueFollow}
											</Tag>
										) : (
											<span className="text-fg-tertiary text-xs tabular-nums">
												0
											</span>
										)
									}
									icon={CalendarClockIcon}
									onClick={() =>
										void navigate({
											search: poolSearch({
												all: true,
												owner: "mine",
												follow: "due",
											}),
										})
									}
									render={<button type="button" />}
								>
									待我跟进
								</NavItem>
								<NavItem
									active={isImportsView}
									extra={
										counts.pendingImports > 0 ? (
											<Tag color="info" size="small">
												{counts.pendingImports}
											</Tag>
										) : undefined
									}
									icon={FileUpIcon}
									onClick={() =>
										void navigate({
											search: poolSearch({ all: true, tab: "imports" }),
										})
									}
									render={<button type="button" />}
								>
									导入与确认
								</NavItem>
							</>
						)}

						<Divider className="my-2" />
						<div className="flex items-center justify-between px-2 py-1">
							<Text size="xs" type="tertiary" weight="medium">
								按池查看
							</Text>
						</div>
						{board.pools.map((p) => {
							const active =
								!isImportsView && !isDueView && activePool?.id === p.id;
							return (
								<NavItem
									active={active}
									extra={
										<span className="text-fg-tertiary text-xs tabular-nums">
											{p.members}
										</span>
									}
									icon={FolderOpenIcon}
									key={p.id}
									onClick={() =>
										void navigate({
											search: poolSearch({ poolId: p.id, tab: "members" }),
										})
									}
									render={<button type="button" />}
									title={
										p.org_path ? `${p.name} · ${orgLabel(p.org_path)}` : p.name
									}
								>
									{p.name}
								</NavItem>
							);
						})}
					</ScrollArea>
				</DraggablePanel>
			</div>

			{/* 右侧主工作区 */}
			<div className="flex min-h-0 min-w-0 flex-1 flex-col">
				<PageHeader
					leadingAction={
						<div className="flex min-w-0 items-center ps-1.5">
							{mobileSwitcher}
							{desktopHeading}
						</div>
					}
					right={headerRight}
					title={null}
				/>
				<ScrollArea className="min-h-0 flex-1">
					<main
						className="mx-auto flex w-full max-w-admin flex-col gap-5 px-6 pt-5 pb-24"
						id="main"
						tabIndex={-1}
					>
						{activeTab === "members" &&
							!isDueView &&
							board.summary.total > 0 && (
								<section
									aria-label="池内跟进概览"
									className="flex flex-wrap items-center gap-2 text-xs"
								>
									{operate && (
										<button
											aria-pressed={owner === "mine" && !follow}
											className={`focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors ${
												owner === "mine" && !follow
													? "border-info/40 bg-info-fill-tertiary font-medium text-info"
													: "border-border-secondary bg-container text-fg-secondary hover:bg-fill-tertiary hover:text-fg"
											}`}
											onClick={() =>
												filter({
													owner:
														owner === "mine" && !follow ? undefined : "mine",
													follow: undefined,
												})
											}
											type="button"
										>
											<span>我负责的</span>
											<span className="font-semibold tabular-nums">
												{board.summary.mine}
											</span>
										</button>
									)}
									<button
										aria-pressed={owner === "unassigned"}
										className={`focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors ${
											owner === "unassigned"
												? "border-primary/40 bg-primary-fill-tertiary font-medium text-primary"
												: "border-border-secondary bg-container text-fg-secondary hover:bg-fill-tertiary hover:text-fg"
										}`}
										onClick={() =>
											filter({
												owner:
													owner === "unassigned" ? undefined : "unassigned",
											})
										}
										type="button"
									>
										<span>未分配</span>
										<span className="font-semibold tabular-nums">
											{board.summary.unassigned}
										</span>
									</button>
									{operate && (
										<button
											aria-pressed={owner === "mine" && follow === "due"}
											className={`focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 transition-colors ${
												owner === "mine" && follow === "due"
													? "border-warning/40 bg-warning-fill-tertiary font-medium text-warning"
													: "border-border-secondary bg-container text-fg-secondary hover:bg-fill-tertiary hover:text-fg"
											}`}
											onClick={() =>
												filter(
													owner === "mine" && follow === "due"
														? { owner: undefined, follow: undefined }
														: { owner: "mine", follow: "due" },
												)
											}
											type="button"
										>
											<span>待我跟进</span>
											<span
												className={`font-semibold tabular-nums ${board.summary.dueFollow > 0 ? "text-warning" : ""}`}
											>
												{board.summary.dueFollow}
											</span>
										</button>
									)}
									<span className="inline-flex items-center gap-1.5 rounded-full bg-fill-tertiary/60 px-2.5 py-1 text-fg-tertiary">
										<span>活跃意向</span>
										<span className="font-medium text-fg-secondary tabular-nums">
											{board.summary.activeIntent}
										</span>
									</span>
								</section>
							)}
						<div className="flex flex-wrap items-center gap-2">
							{activeTab === "members" ? (
								<>
									<SelectFilter
										label="跟进人"
										value={owner ?? ""}
										options={[
											...(operate
												? OWNER_SELECT_OPTIONS
												: READONLY_OWNER_SELECT_OPTIONS),
											...colleagueOwners.map(
												(o) => [o.id, `${o.name} · ${o.count}`] as const,
											),
										]}
										change={(v) => filter({ owner: v || undefined })}
									/>
									<SelectFilter
										label="求职状态"
										value={intent ?? ""}
										options={INTENT_FILTER_OPTIONS}
										change={(v) => filter({ intent: v })}
									/>
									{!isDueView && (
										<SelectFilter
											label="跟进日期"
											value={follow ?? ""}
											options={FOLLOW_FILTER_OPTIONS}
											change={(v) => filter({ follow: v })}
										/>
									)}
									<div className="ms-auto flex items-center gap-1.5">
										<SearchBar
											aria-label="搜索姓名、公司、岗位或备注"
											disabled={
												!activePool && !target?.all && !board.pools.length
											}
											expandable
											loading={pending}
											onChange={setNeedle}
											onSearch={(term) =>
												void navigate({
													search: search(activePool?.id, activeTab, 1, term),
												})
											}
											placeholder="姓名、公司或备注"
											value={needle}
										/>
										<SelectFilter
											label="排序"
											value={sort ?? "follow"}
											options={[
												["follow", "跟进日从早到晚"],
												["recent", "联系日从新到旧"],
												["name", "姓名"],
											]}
											change={(v) => filter({ sort: v })}
										/>
									</div>
								</>
							) : (
								<>
									<FilterPills
										aria-label="导入状态范围"
										onChange={(v) =>
											filter({
												pendingOnly: v === "pending" ? true : undefined,
											})
										}
										options={IMPORT_FILTER_OPTIONS}
										value={pendingOnly ? "pending" : "all"}
									/>
									<div className="ms-auto">
										<SearchBar
											aria-label="搜索文件名或状态说明"
											className="w-64 max-w-full"
											disabled={!board.pools.length}
											loading={pending}
											onChange={setNeedle}
											onSearch={(term) =>
												void navigate({
													search: search(activePool?.id, activeTab, 1, term),
												})
											}
											placeholder="搜索文件名或状态"
											value={needle}
										/>
									</div>
								</>
							)}
						</div>

						<ListSurface busy={pending}>
							{empty ? (
								!board.pools.length ? (
									<Empty
										description="请联系管理员配置人才池或数据范围。"
										icon={FolderOpenIcon}
										size="large"
										title="暂无可访问的人才池"
									/>
								) : filtered ? (
									<Empty
										action={
											<Button
												disabled={pending}
												onClick={() =>
													void navigate({
														search: poolSearch({
															poolId: selected?.id,
															all: selected ? undefined : true,
															tab: list.tab,
														}),
													})
												}
											>
												{q ? "清除搜索" : "查看全部"}
											</Button>
										}
										icon={SearchXIcon}
										size="large"
										title={
											isDueView
												? "今日没有到期或逾期的跟进任务"
												: list.tab === "members"
													? "没有匹配的候选人"
													: "没有匹配的导入记录"
										}
									/>
								) : (
									<Empty
										action={
											operate && (
												<Button
													disabled={pending}
													icon={UploadIcon}
													onClick={openUpload}
													type="primary"
												>
													上传简历
												</Button>
											)
										}
										description={
											list.tab === "members"
												? operate
													? "可将 PDF 简历直接拖入此页面，或点击按钮批量上传，解析后自动去重入池。"
													: "外部人才池用于长期沉淀外部候选人简历与跟进记录。"
												: "你上传到人才池的简历解析进度和待确认任务会显示在这里。"
										}
										icon={list.tab === "members" ? UsersIcon : FileUpIcon}
										size="large"
										title={
											list.tab === "members"
												? "池内还没有候选人"
												: "还没有导入记录"
										}
									/>
								)
							) : (
								<Table
									inert={pending}
									aria-label={
										list.tab === "members" ? "池内候选人" : "我的导入记录"
									}
									footer={
										list.table.pages > 1 && (
											<TablePager
												linkTo={(page, state) => (
													<TablePageLink
														{...state}
														search={search(selected?.id, list.tab, page)}
														to="/pools"
													/>
												)}
												pending={pending}
												table={list.table}
												units={
													list.tab === "members"
														? { row: "位", total: "人" }
														: { row: "条", total: "条" }
												}
											/>
										)
									}
									narrow="cards"
								>
									{list.tab === "members" ? (
										<>
											<TableHeader>
												<TableRow>
													<TableHead className="w-10">
														<Checkbox
															aria-label="选择本页外部候选人"
															disabled={!candidates.length}
															checked={
																picked.length > 0 &&
																picked.length === candidates.length
															}
															indeterminate={
																picked.length > 0 &&
																picked.length < candidates.length
															}
															onChange={(checked) =>
																select(checked ? candidates : [])
															}
														/>
													</TableHead>
													<TableHead>候选人</TableHead>
													<TableHead>跟进人</TableHead>
													<TableHead>求职状态</TableHead>
													<TableHead>跟进进度</TableHead>
													<TableHead>联系备注</TableHead>
													{operate && <TableHead />}
												</TableRow>
											</TableHeader>
											<TableBody>
												{list.table.rows.map((m) => {
													const detail = {
														to: "/pools/$personId",
														resetScroll: false,
														params: { personId: m.personId },
														search: search(
															selected?.id,
															list.tab,
															list.table.page,
														),
													} as const;
													const role = dots(m.company, m.title);
													return (
														<TableRow
															key={m.personId}
															data-state={
																picked.includes(m.personId)
																	? "selected"
																	: undefined
															}
															onActivate={() => void router.navigate(detail)}
														>
															<TableCell cellLabel="选择">
																{m.talentType === "外部候选人" && (
																	<Checkbox
																		aria-label={`选择${m.name}`}
																		checked={picked.includes(m.personId)}
																		onChange={(checked) =>
																			select(
																				checked
																					? [...picked, m.personId]
																					: picked.filter(
																							(id) => id !== m.personId,
																						),
																			)
																		}
																	/>
																)}
															</TableCell>
															<TableCell
																cellSlot="title"
																className="min-w-40 max-w-56"
															>
																<div className="flex flex-col gap-0.5">
																	<TextLink
																		render={
																			<Link {...detail} preload={false} />
																		}
																		tabIndex={-1}
																	>
																		{m.name}
																	</TextLink>
																	{role && (
																		<span className="truncate text-fg-secondary text-xs">
																			{role}
																		</span>
																	)}
																</div>
															</TableCell>
															<TableCell
																cellLabel="跟进人"
																className="whitespace-nowrap"
															>
																{m.talentType !== "外部候选人" ? (
																	<span className="text-fg-tertiary">—</span>
																) : m.ownerId &&
																	currentUserId &&
																	m.ownerId === currentUserId ? (
																	<Tag
																		color="info"
																		size="small"
																		variant="filled"
																	>
																		我负责
																	</Tag>
																) : m.ownerId ? (
																	<Tag
																		color={
																			m.ownerProtected ? "warning" : undefined
																		}
																		size="small"
																		title={
																			m.ownerProtected
																				? "近期活跃保护期内"
																				: "已过保护期"
																		}
																		variant="filled"
																	>
																		{m.ownerName}
																	</Tag>
																) : (
																	<Text size="xs" type="tertiary">
																		未分配
																	</Text>
																)}
															</TableCell>
															<TableCell
																cellLabel="求职状态"
																className="whitespace-nowrap"
															>
																<QuickStatusPopover
																	canOperate={
																		operate && m.talentType === "外部候选人"
																	}
																	intent={m.touchIntent}
																	nextFollowUpAt={m.nextFollowUpAt}
																	onOpenFullTouch={() =>
																		setDialog({
																			kind: "contact",
																			person: m.personId,
																			name: m.name,
																			ownerId: m.ownerId,
																			ownerName: m.ownerName,
																			ownerProtected: m.ownerProtected,
																		})
																	}
																	onSaved={actions.refresh}
																	owner={{
																		id: m.ownerId,
																		name: m.ownerName,
																		activeProtection: m.ownerProtected,
																	}}
																	personId={m.personId}
																	saveTouch={actions.recordTouch}
																	today={currentDay}
																/>
															</TableCell>
															<TableCell
																cellLabel="跟进进度"
																className="whitespace-nowrap"
															>
																<FollowUpProgress
																	lastTouchedAt={m.lastTouchedAt}
																	nextFollowUpAt={m.nextFollowUpAt}
																	today={currentDay}
																/>
															</TableCell>
															<TableCell
																cellLabel="联系备注"
																className="text-fg-secondary"
																title={m.latestNotes || undefined}
															>
																<span className="block max-w-28 truncate 2xl:max-w-64">
																	{m.latestNotes || "—"}
																</span>
															</TableCell>
															{operate && (
																<TableCell
																	cellLabel="操作"
																	cellSlot="extra"
																	className="whitespace-nowrap text-end"
																>
																	{m.talentType === "外部候选人" && (
																		<Button
																			className="text-fg-secondary hover:text-fg"
																			onClick={(e) => {
																				e.stopPropagation();
																				setDialog({
																					kind: "contact",
																					person: m.personId,
																					name: m.name,
																					ownerId: m.ownerId,
																					ownerName: m.ownerName,
																					ownerProtected: m.ownerProtected,
																				});
																			}}
																			size="small"
																			type="text"
																		>
																			登记联系
																		</Button>
																	)}
																</TableCell>
															)}
														</TableRow>
													);
												})}
											</TableBody>
										</>
									) : (
										<>
											<TableHeader>
												<TableRow>
													<TableHead className="w-full">文件名</TableHead>
													<TableHead>状态</TableHead>
													<TableHead className="text-end">操作</TableHead>
												</TableRow>
											</TableHeader>
											<TableBody>
												{list.table.rows.map((t) => {
													const [label, color] = IMPORT_STATUS[t.status] ?? [
														t.status,
														undefined,
													];
													const statusTag = (
														<Tag color={color} size="small">
															<span>{label}</span>
															{t.message && (
																<Icon icon={CircleAlertIcon} size={12} />
															)}
														</Tag>
													);
													return (
														<TableRow key={t.id}>
															<TableCell cellSlot="title" className="break-all">
																{t.filename}
															</TableCell>
															<TableCell
																cellLabel="状态"
																className="whitespace-nowrap"
															>
																{t.message ? (
																	<Tooltip title={t.message}>
																		{statusTag}
																	</Tooltip>
																) : (
																	statusTag
																)}
															</TableCell>
															<TableCell
																cellLabel="操作"
																cellSlot="extra"
																className="whitespace-nowrap text-end"
															>
																<div className="inline-flex flex-nowrap items-center justify-end gap-1">
																	{reviewable(t.status) && (
																		<Button
																			render={
																				<Link
																					params={{ taskId: t.id }}
																					to="/pools/imports/$taskId"
																				/>
																			}
																			size="small"
																			type={
																				t.status === "review" ? "fill" : "text"
																			}
																		>
																			确认简历
																		</Button>
																	)}
																	{t.status === "failed" && (
																		<ActionIcon
																			icon={RotateCwIcon}
																			onClick={() =>
																				actions
																					.decide(t.id, "retry")
																					.catch(showError)
																			}
																			size="small"
																			title="重新解析"
																		/>
																	)}
																	{t.person_id && (
																		<Button
																			className="text-fg-secondary hover:text-fg"
																			render={
																				<Link
																					params={{ personId: t.person_id }}
																					preload={false}
																					search={search(
																						selected?.id,
																						list.tab,
																						list.table.page,
																					)}
																					resetScroll={false}
																					to="/pools/$personId"
																				/>
																			}
																			size="small"
																			type="text"
																		>
																			查看档案
																		</Button>
																	)}
																</div>
															</TableCell>
														</TableRow>
													);
												})}
											</TableBody>
										</>
									)}
								</Table>
							)}
						</ListSurface>

						{!pending && picked.length > 0 && (
							<div className="pointer-events-none sticky bottom-6 z-stick flex justify-center">
								<Toolbar
									aria-label="已选择的外部候选人"
									className="pointer-events-auto transition-[opacity,translate] duration-200 ease-out starting:translate-y-2 starting:opacity-0"
								>
									<Text aria-live="polite" className="me-2" weight="medium">
										已选 <span className="tabular-nums">{picked.length}</span>{" "}
										人
									</Text>
									<CollectToList
										people={picked}
										label="加入寻访清单"
										trigger={(open, opening) => (
											<ToolbarButton
												onClick={open}
												render={
													<Button
														icon={ListPlusIcon}
														loading={opening}
														size="small"
														type="text"
													/>
												}
											>
												加入寻访清单
											</ToolbarButton>
										)}
									/>
									{operate && actions.assignOwners && currentUserId && (
										<Popover
											className="w-56 p-2.5"
											content={
												<div className="flex flex-col gap-1.5">
													<button
														className="focus-ring flex w-full cursor-pointer items-center justify-between rounded-sm border-0 bg-transparent px-2 py-1.5 text-start text-fg text-xs transition-colors hover:bg-fill-tertiary disabled:opacity-50"
														disabled={bulkOwnerBusy}
														onClick={() =>
															void runBulkAssign(currentUserId, "批量认领跟进")
														}
														type="button"
													>
														<span>认领由我跟进</span>
													</button>
													<Divider className="my-0.5" />
													<Text className="px-2" size="xs" type="tertiary">
														分配给同事
													</Text>
													{(bulkAssignees ?? colleagueOwners).length > 4 && (
														<Input
															aria-label="筛选同事"
															onChange={(e) =>
																setBulkAssigneeQuery(e.target.value)
															}
															placeholder="搜索同事姓名"
															size="small"
															value={bulkAssigneeQuery}
														/>
													)}
													<ScrollArea className="max-h-40" scrollFade>
														{bulkAssigneesLoading ? (
															<Text
																className="block px-2 py-1.5"
																size="xs"
																type="tertiary"
															>
																正在载入同事列表…
															</Text>
														) : selectableAssignees.length > 0 ? (
															<div className="flex flex-col gap-0.5">
																{selectableAssignees.map((colleague) => (
																	<button
																		className="focus-ring flex w-full cursor-pointer items-center justify-between rounded-sm border-0 bg-transparent px-2 py-1.5 text-start text-fg text-xs transition-colors hover:bg-fill-tertiary disabled:opacity-50"
																		disabled={bulkOwnerBusy}
																		key={colleague.id}
																		onClick={() =>
																			void runBulkAssign(
																				colleague.id,
																				`分配给 ${colleague.name}`,
																			)
																		}
																		type="button"
																	>
																		<span className="truncate">
																			{colleague.name}
																		</span>
																	</button>
																))}
															</div>
														) : (
															<Text
																className="block px-2 py-1.5"
																size="xs"
																type="tertiary"
															>
																{bulkAssigneeQuery.trim()
																	? "没有匹配的同事"
																	: "暂无可分配的同事"}
															</Text>
														)}
													</ScrollArea>
													<Divider className="my-0.5" />
													<button
														className="focus-ring flex w-full cursor-pointer items-center justify-between rounded-sm border-0 bg-transparent px-2 py-1.5 text-start text-fg-secondary text-xs transition-colors hover:bg-fill-tertiary disabled:opacity-50"
														disabled={bulkOwnerBusy}
														onClick={() =>
															void runBulkAssign(null, "批量释放归属")
														}
														type="button"
													>
														<span>释放跟进归属</span>
													</button>
												</div>
											}
											onOpenChange={(next) => void openBulkAssign(next)}
											open={bulkOwnerOpen}
											placement="top"
										>
											<ToolbarButton
												render={
													<Button
														icon={UserRoundIcon}
														loading={bulkOwnerBusy}
														size="small"
														type="text"
													/>
												}
											>
												分配跟进
											</ToolbarButton>
										</Popover>
									)}
									{operate && (
										<AddToPool
											people={picked}
											label="加入其他池"
											memberships={selected ? [selected.name] : []}
											trigger={(open, opening) => (
												<ToolbarButton
													onClick={open}
													render={
														<Button
															icon={FolderInputIcon}
															loading={opening}
															size="small"
															type="text"
														/>
													}
												>
													加入其他池
												</ToolbarButton>
											)}
										/>
									)}
									<ToolbarSeparator />
									<ToolbarButton
										onClick={() => select([])}
										render={
											<ActionIcon icon={XIcon} size="small" title="清空已选" />
										}
									/>
								</Toolbar>
							</div>
						)}
					</main>
				</ScrollArea>
			</div>

			{/* 整页拖拽上传遮罩 */}
			{draggingFile && (
				<div className="pointer-events-none absolute inset-3 z-stick flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-primary border-dashed bg-container/90 backdrop-blur-xs">
					<Icon className="text-primary" icon={UploadIcon} size={28} />
					<Text weight="medium">
						松开即可上传 PDF 简历到「{(activePool ?? board.pools[0])?.name}」
					</Text>
					<Text size="xs" type="secondary">
						后台异步上传解析，不打断当前浏览
					</Text>
				</div>
			)}

			{/* 右下角非阻塞后台上传进度面板 */}
			{uploadQueue.length > 0 && (
				<FloatingPanel
					collapsed={queueCollapsed}
					footer={
						<Button
							onClick={() =>
								void navigate({
									search: poolSearch({ all: true, tab: "imports" }),
								})
							}
							size="small"
							type="text"
						>
							查看导入与确认队列
						</Button>
					}
					onClose={uploadingCount === 0 ? () => setUploadQueue([]) : undefined}
					onToggleCollapse={() => setQueueCollapsed((v) => !v)}
					title={
						<span className="flex items-center gap-2 truncate">
							{uploadingCount > 0 ? (
								<Icon
									className="shrink-0 animate-spin text-info"
									icon={LoaderCircleIcon}
									size={14}
								/>
							) : (
								<Icon
									className="shrink-0 text-success"
									icon={CircleCheckIcon}
									size={14}
								/>
							)}
							<span className="truncate">
								{uploadingCount > 0
									? `正在上传简历（${doneCount}/${uploadQueue.length}）`
									: `简历上传完成（${doneCount}/${uploadQueue.length}）`}
							</span>
						</span>
					}
				>
					<div className="flex flex-col gap-2 py-1">
						{uploadingCount > 0 && (
							<Progress
								aria-label="简历上传进度"
								max={uploadQueue.length}
								value={doneCount}
							/>
						)}
						{uploadQueue.map((item) => (
							<div
								className="flex items-center justify-between gap-2 rounded-md px-2 py-2 text-xs hover:bg-fill-tertiary"
								key={item.id}
							>
								<span className="min-w-0 truncate text-fg">{item.name}</span>
								<span className="shrink-0">
									{item.status === "uploading" ? (
										<Tag color="info" size="small">
											上传中
										</Tag>
									) : item.status === "done" ? (
										<Tag color="success" size="small">
											已排队
										</Tag>
									) : (
										<Tooltip title={item.error}>
											<Tag color="error" size="small">
												失败
											</Tag>
										</Tooltip>
									)}
								</span>
							</div>
						))}
					</div>
				</FloatingPanel>
			)}

			{dialog?.kind === "contact" && (
				<Modal
					open
					onCancel={() => setDialog(null)}
					title={`登记联系 · ${dialog.name}`}
				>
					<ModalBody>
						<TouchForm
							draft={(text, today) =>
								actions.draftTouch(dialog.person, text, today)
							}
							onCancel={() => setDialog(null)}
							owner={{
								id: dialog.ownerId,
								name: dialog.ownerName,
								activeProtection: dialog.ownerProtected,
							}}
							save={async (touch) => {
								await actions.recordTouch(dialog.person, touch);
								setDialog(null);
								await actions.refresh();
							}}
						/>
					</ModalBody>
				</Modal>
			)}
			{dialog?.kind === "upload" && (
				<ResumeUpload
					options={selected ? undefined : board.pools}
					afterClose={(uploadedPool) => {
						setDialog(null);
						if (uploadedPool) void showImports(uploadedPool);
					}}
					refreshImports={actions.refresh}
					onUpload={actions.upload}
					selected={dialog.pool}
				/>
			)}
			{dialog?.kind === "settings" && (
				<PoolSettings
					afterClose={() => setDialog(null)}
					loadOrgs={actions.orgs}
					onSave={actions.savePool}
					selected={dialog.pool}
				/>
			)}
			{children}
		</section>
	);
}
