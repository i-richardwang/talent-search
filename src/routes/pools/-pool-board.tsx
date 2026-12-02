import {
	Link,
	useLoaderData,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import {
	ChevronDownIcon,
	CircleAlertIcon,
	FileUpIcon,
	FolderInputIcon,
	FolderOpenIcon,
	ListPlusIcon,
	RotateCwIcon,
	SearchXIcon,
	Settings2Icon,
	UploadIcon,
	UsersIcon,
	XIcon,
} from "lucide-react";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useMemo,
	useState,
} from "react";
import { AddToPool } from "#/components/add-to-pool";
import {
	CandidateIntentTag,
	FOLLOW_FILTER_OPTIONS,
	FollowUpProgress,
	INTENT_FILTER_OPTIONS,
	SelectFilter,
} from "#/components/candidate-status";
import { TouchForm } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { ResumeUpload } from "#/components/resume-upload";
import { CollectToList } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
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
import { Modal, ModalBody } from "#/components/ui/modal";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Tabs } from "#/components/ui/tabs";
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
import {
	AdminPage,
	ListSurface,
	useSearchDraft,
} from "#/routes/-components/admin-page";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { poll } from "#/routes/-lib/poll";
import type { loadPoolBoard, reviewResume } from "#/server/talent-functions";
import type { PoolSummary } from "#/server/talent-pools";
import { PoolSettings } from "./-pool-settings";
import { ResumeReview } from "./-resume-review";
import { poolSearch } from "./-search";

type Board = Awaited<ReturnType<typeof loadPoolBoard>>;
export type ReviewPayload = Awaited<ReturnType<typeof reviewResume>>;

/** 人才池页面的全部读写动作，由路由接线，设计系统可传样例桩实现完整交互。 */
export type PoolActions = {
	draftTouch: (person: string, text: string, today: string) => Promise<Touch>;
	recordTouch: (person: string, touch: Touch) => Promise<void>;
	review: (id: string) => Promise<ReviewPayload>;
	decide: (id: string, choice: Decision | "retry") => Promise<void>;
	upload: (poolId: string, file: File, touch: Touch | null) => Promise<void>;
	savePool: (input: {
		id?: string;
		name: string;
		org: string | null;
	}) => Promise<void>;
	orgs: () => Promise<OrgNode[]>;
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

const OWNER_FILTER_OPTIONS = [
	{ value: "all", label: "全部" },
	{ value: "mine", label: "我跟进的" },
] as const;

function reviewable(status: string) {
	return status === "review" || status === "failed";
}

function showError(error: unknown) {
	toast.error(error instanceof Error ? error.message : "操作未完成");
}

type ReviewTask = { id: string; filename: string; message: string };

type PoolDialog =
	| { kind: "contact"; person: string; name: string }
	| { kind: "upload"; pool: PoolSummary }
	| { kind: "settings"; pool: PoolSummary | undefined }
	| { kind: "loadingReview"; task: ReviewTask }
	| { kind: "review"; task: ReviewTask; value: ReviewPayload };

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
	const { operate } = usePoolPermissions();
	const router = useRouter();
	const navigate = useNavigate({ from: "/pools" });
	const { list, q } = board;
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
	const { mine, intent, follow, sort, pendingOnly } = target ?? {};
	const [needle, setNeedle] = useSearchDraft(
		query,
		`${poolId ?? ""}:${activeTab}`,
	);
	const empty = list.table.rows.length === 0;
	const filtered = Boolean(q || mine || intent || follow || pendingOnly);
	const uploadInHeader = board.pools.length > 0 && (!empty || filtered);
	// 每次切换列表都开始新的选择，返回相同筛选时也一样。
	const scope = useMemo(
		() => ({
			poolId,
			activeTab,
			page,
			query,
			mine,
			intent,
			follow,
			sort,
			pendingOnly,
		}),
		[poolId, activeTab, page, query, mine, intent, follow, sort, pendingOnly],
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
						mine,
						intent,
						follow,
						sort,
					}),
			all: pool ? undefined : target?.all,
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

	async function openReview(task: ReviewTask) {
		const request = { kind: "loadingReview", task } as const;
		const location = router.state.location.href;
		setDialog(request);
		try {
			const value = await actions.review(task.id);
			const stillHere = router.state.location.href === location;
			setDialog((current) =>
				current === request
					? stillHere
						? { kind: "review", task, value }
						: null
					: current,
			);
		} catch (error) {
			setDialog((current) => (current === request ? null : current));
			showError(error);
		}
	}

	async function showImports(poolId: string) {
		const alreadyShowingImports =
			board.selected === poolId &&
			list.tab === "imports" &&
			list.table.page === 1 &&
			!pendingOnly &&
			!q;
		try {
			if (alreadyShowingImports) await actions.refresh();
			else await navigate({ search: poolSearch({ poolId, tab: "imports" }) });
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

	const poolSelector = (
		<div className="flex min-w-0 items-center">
			<h1 className="sr-only">外部人才池</h1>
			<DropdownMenuRoot>
				<DropdownMenuTrigger>
					<Button
						className="font-medium text-fg"
						disabled={board.pools.length === 0}
						icon={FolderOpenIcon}
						type="text"
					>
						<span className="truncate">
							{activePool?.name ?? (target?.all ? "全部人才池" : "选择人才池")}
						</span>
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
									closeOnClick: true,
									onValueChange: (id) =>
										void navigate({
											search: {
												...search(id || undefined, activeTab, 1, ""),
												all: id ? undefined : true,
											},
										}),
									options: [
										{ label: "全部人才池", value: "" },
										...board.pools.map((p) => ({
											desc: p.org_path
												? orgLabel(p.org_path)
												: "所有已开通人才池的账号",
											label: p.name,
											value: p.id,
										})),
									],
									type: "radio",
									value: activePool?.id ?? "",
								},
							])}
						</DropdownMenuPopup>
					</DropdownMenuPositioner>
				</DropdownMenuPortal>
			</DropdownMenuRoot>
		</div>
	);

	const headerRight = (
		<div className="flex items-center gap-2">
			{selected && (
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

	return (
		<AdminPage leadingAction={poolSelector} right={headerRight} title={null}>
			<div className="flex flex-col gap-4">
				{operate && (
					<Tabs
						activeKey={activeTab}
						items={[
							{ key: "members", label: "池内候选人" },
							{ key: "imports", label: "我的导入记录" },
						]}
						onChange={(tab) =>
							void navigate({
								search: search(
									activePool?.id,
									tab === "imports" ? "imports" : "members",
									1,
									"",
								),
							})
						}
						variant="square"
					/>
				)}

				<div className="flex flex-wrap items-center gap-2">
					{activeTab === "members" ? (
						<>
							{operate && (
								<>
									<FilterPills
										aria-label="跟进归属"
										onChange={(v) =>
											filter({ mine: v === "mine" ? true : undefined })
										}
										options={OWNER_FILTER_OPTIONS}
										value={mine ? "mine" : "all"}
									/>
									<span
										aria-hidden
										className="h-3.5 w-px bg-border-secondary"
									/>
								</>
							)}
							<SelectFilter
								label="求职状态"
								value={intent ?? ""}
								options={INTENT_FILTER_OPTIONS}
								change={(v) => filter({ intent: v })}
							/>
							<SelectFilter
								label="跟进日期"
								value={follow ?? ""}
								options={FOLLOW_FILTER_OPTIONS}
								change={(v) => filter({ follow: v })}
							/>
							<div className="ms-auto flex items-center gap-1.5">
								<SearchBar
									aria-label="搜索姓名、公司、岗位或备注"
									disabled={!activePool && !target?.all}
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
						<SearchBar
							aria-label="搜索文件名或状态说明"
							className="w-64 max-w-full"
							disabled={!activePool && !target?.all}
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
					)}
				</div>
				{((activeTab === "members" && mine && follow === "due") ||
					(activeTab === "imports" && pendingOnly)) && (
					<Alert
						role="status"
						title={
							activeTab === "members"
								? "仅显示由我跟进、今日到期或已逾期的候选人。"
								: "仅显示我的待确认简历。"
						}
						action={
							<Button
								size="small"
								onClick={() =>
									navigate({
										search: poolSearch({
											all: target?.all,
											poolId: selected?.id,
											tab: activeTab,
										}),
									})
								}
							>
								查看全部
							</Button>
						}
					/>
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
												all: target?.all,
												tab: list.tab,
											}),
										})
									}
								>
									{q ? "清除搜索" : "清除筛选"}
								</Button>
							}
							icon={SearchXIcon}
							size="large"
							title={
								list.tab === "members"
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
										? "外部人才池用于长期沉淀外部候选人简历与跟进记录。支持批量上传 PDF 简历，解析后自动去重入池。"
										: "外部人才池用于长期沉淀外部候选人简历与跟进记录。"
									: "你上传到当前人才池的简历解析进度和待确认任务会显示在这里。"
							}
							icon={list.tab === "members" ? UsersIcon : FileUpIcon}
							size="large"
							title={
								list.tab === "members" ? "池内还没有候选人" : "还没有导入记录"
							}
						/>
					)
				) : (
					<Table
						inert={pending}
						aria-label={list.tab === "members" ? "池内候选人" : "我的导入记录"}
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
													picked.length > 0 && picked.length < candidates.length
												}
												onChange={(checked) =>
													select(checked ? candidates : [])
												}
											/>
										</TableHead>
										<TableHead className="w-[32%]">候选人</TableHead>
										<TableHead>求职状态</TableHead>
										<TableHead>跟进进度</TableHead>
										<TableHead className="w-[34%]">联系备注</TableHead>
										{operate && <TableHead />}
									</TableRow>
								</TableHeader>
								<TableBody>
									{list.table.rows.map((m) => {
										const detail = {
											to: "/pools/$personId",
											resetScroll: false,
											params: { personId: m.personId },
											search: search(selected?.id, list.tab, list.table.page),
										} as const;
										const role = dots(m.company, m.title);
										return (
											<TableRow
												key={m.personId}
												data-state={
													picked.includes(m.personId) ? "selected" : undefined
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
																		: picked.filter((id) => id !== m.personId),
																)
															}
														/>
													)}
												</TableCell>
												<TableCell cellSlot="title" className="min-w-44">
													<div className="flex flex-col gap-0.5">
														<TextLink
															render={<Link {...detail} preload={false} />}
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
													cellLabel="求职状态"
													className="whitespace-nowrap"
												>
													<CandidateIntentTag intent={m.touchIntent} />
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
													<span className="block max-w-48 truncate sm:max-w-72">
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
												{t.message && <Icon icon={CircleAlertIcon} size={12} />}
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
														<Tooltip title={t.message}>{statusTag}</Tooltip>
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
																loading={
																	dialog?.kind === "loadingReview" &&
																	dialog.task.id === t.id
																}
																onClick={() => void openReview(t)}
																size="small"
																type={t.status === "review" ? "fill" : "text"}
															>
																确认简历
															</Button>
														)}
														{t.status === "failed" && (
															<ActionIcon
																icon={RotateCwIcon}
																onClick={() =>
																	actions.decide(t.id, "retry").catch(showError)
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
							已选 <span className="tabular-nums">{picked.length}</span> 人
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
							render={<ActionIcon icon={XIcon} size="small" title="清空已选" />}
						/>
					</Toolbar>
				</div>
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
			{dialog?.kind === "review" && (
				<ResumeReview
					afterClose={() => setDialog(null)}
					candidates={dialog.value.candidates}
					capturedOn={dialog.value.capturedOn}
					filename={dialog.task.filename}
					initial={dialog.value.draft}
					initialTouch={dialog.value.touch}
					notice={dialog.task.message}
					onDecision={(choice) => actions.decide(dialog.task.id, choice)}
					taskId={dialog.task.id}
				/>
			)}
			{children}
		</AdminPage>
	);
}
