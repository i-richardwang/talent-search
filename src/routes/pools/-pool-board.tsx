import {
	Link,
	useLoaderData,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import {
	ChevronDownIcon,
	FileUpIcon,
	FolderOpenIcon,
	RotateCwIcon,
	SearchXIcon,
	Settings2Icon,
	UploadIcon,
	UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { AddToPool } from "#/components/add-to-pool";
import { TouchForm, touchIntentColor } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { ResumeUpload } from "#/components/resume-upload";
import { CollectToList } from "#/components/sourcing-list-actions";
import { StatusBadge, type StatusTone } from "#/components/status-badge";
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
import { FilterButton } from "#/components/ui/filter-button";
import { Icon } from "#/components/ui/icon";
import { Modal, ModalBody } from "#/components/ui/modal";
import { SearchBar } from "#/components/ui/search-bar";
import { Segmented } from "#/components/ui/segmented";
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
import { Toolbar, ToolbarButton } from "#/components/ui/toolbar";
import type { Decision } from "#/ingestion/decision";
import type { Touch } from "#/ingestion/touch";
import { TOUCH_INTENTS } from "#/ingestion/touch";
import { dots } from "#/lib/format";
import { type OrgNode, orgLabel } from "#/lib/org";
import { selectTalentPool } from "#/lib/talent-pool";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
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

const statuses: Record<string, [string, StatusTone]> = {
	queued: ["等待解析", "pending"],
	processing: ["正在解析", "running"],
	review: ["待确认", "interrupted"],
	added: ["已入池", "success"],
	duplicate: ["已存在", "success"],
	cancelled: ["已放弃", "pending"],
	failed: ["解析未完成", "error"],
};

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
}: {
	board: Board;
	actions: PoolActions;
	pending?: boolean;
	target?: ReturnType<typeof poolSearch>;
}) {
	const { user } = useLoaderData({ from: "__root__" });
	const { operate } = usePoolPermissions();
	const router = useRouter();
	const navigate = useNavigate({ from: "/pools" });
	const { list, q } = board;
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

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 flex-wrap items-center gap-2.5">
						<DropdownMenuRoot>
							<DropdownMenuTrigger>
								<Button
									disabled={board.pools.length === 0}
									icon={FolderOpenIcon}
								>
									<span>
										{activePool?.name ??
											(target?.all ? "全部人才池" : "选择人才池")}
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
						{operate && (
							<Segmented
								aria-label="人才池视图"
								onChange={(tab) =>
									void navigate({ search: search(activePool?.id, tab, 1, "") })
								}
								options={[
									{ value: "members", label: "池内候选人" },
									{ value: "imports", label: "我的导入记录" },
								]}
								value={activeTab}
							/>
						)}
					</div>

					<div className="flex items-center gap-2">
						{selected && (
							<Button render={<Link to="/" search={{ pool: selected.name }} />}>
								在此池中搜人
							</Button>
						)}
						{user?.admin && (
							<Button
								disabled={pending}
								icon={Settings2Icon}
								onClick={() => setDialog({ kind: "settings", pool: selected })}
							>
								管理人才池
							</Button>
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
				</div>

				<div className="flex flex-wrap items-center gap-3">
					<SearchBar
						aria-label={
							activeTab === "members"
								? "搜索姓名、公司、岗位或备注"
								: "搜索文件名或状态说明"
						}
						className="max-w-64"
						disabled={!activePool && !target?.all}
						loading={pending}
						onChange={setNeedle}
						onSearch={(term) =>
							void navigate({
								search: search(activePool?.id, activeTab, 1, term),
							})
						}
						placeholder={
							activeTab === "members"
								? "搜索姓名、公司、岗位或备注"
								: "搜索文件名或状态说明"
						}
						value={needle}
					/>
					{activeTab === "members" && (
						<div className="flex flex-wrap gap-2">
							{operate && (
								<BoardFilter
									label="归属"
									value={mine ? "mine" : ""}
									options={[
										["", "全部可见"],
										["mine", "我跟进的"],
									]}
									change={(v) => filter({ mine: v ? true : undefined })}
								/>
							)}
							<BoardFilter
								label="求职状态"
								value={intent ?? ""}
								options={[
									["", "全部状态"],
									...["未触达", "已联系未明确", ...TOUCH_INTENTS].map(
										(v) => [v, v] as const,
									),
								]}
								change={(v) => filter({ intent: v })}
							/>
							<BoardFilter
								label="跟进日期"
								value={follow ?? ""}
								options={[
									["", "全部日期"],
									["due", "今日及逾期"],
									["week", "7 天内跟进"],
									["unset", "未设跟进"],
								]}
								change={(v) => filter({ follow: v })}
							/>
							<BoardFilter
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
										? "支持批量上传 PDF 简历，解析后自动去重入池。"
										: undefined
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
										<TableHead>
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
										<TableHead>姓名</TableHead>
										<TableHead className="w-[30%]">最近公司 / 岗位</TableHead>
										<TableHead>求职状态</TableHead>
										<TableHead>下次跟进日</TableHead>
										<TableHead>最近联系日期</TableHead>
										<TableHead className="w-[32%]">联系备注</TableHead>
										{operate && <TableHead>操作</TableHead>}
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
												<TableCell
													cellSlot="title"
													className="whitespace-nowrap"
												>
													<TextLink
														render={<Link {...detail} preload={false} />}
														tabIndex={-1}
													>
														{m.name}
													</TextLink>
												</TableCell>
												<TableCell
													cellLabel="最近公司 / 岗位"
													className="min-w-44 text-fg-secondary"
												>
													{dots(m.company, m.title) || "—"}
												</TableCell>
												<TableCell
													cellLabel="求职状态"
													className="whitespace-nowrap"
												>
													{m.touchIntent ? (
														<Tag
															color={touchIntentColor(m.touchIntent)}
															size="small"
														>
															{m.touchIntent}
														</Tag>
													) : (
														"—"
													)}
												</TableCell>
												<TableCell
													cellLabel="下次跟进日"
													className="whitespace-nowrap text-fg-secondary tabular-nums"
												>
													{m.nextFollowUpAt ?? "—"}
												</TableCell>
												<TableCell
													cellLabel="最近联系日期"
													className="whitespace-nowrap text-fg-secondary tabular-nums"
												>
													{m.lastTouchedAt ?? "—"}
												</TableCell>
												<TableCell
													cellLabel="联系备注"
													className="text-fg-secondary"
													title={m.latestNotes || undefined}
												>
													<span className="block max-w-44 truncate sm:max-w-72">
														{m.latestNotes || "—"}
													</span>
												</TableCell>
												{operate && (
													<TableCell cellLabel="操作">
														{m.talentType === "外部候选人" && (
															<Button
																size="small"
																onClick={(e) => {
																	e.stopPropagation();
																	setDialog({
																		kind: "contact",
																		person: m.personId,
																		name: m.name,
																	});
																}}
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
										<TableHead>操作</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{list.table.rows.map((t) => {
										const [label, tone] = statuses[t.status] ?? [
											t.status,
											"pending",
										];
										return (
											<TableRow key={t.id}>
												<TableCell cellSlot="title" className="break-all">
													{t.filename}
												</TableCell>
												<TableCell
													cellLabel="状态"
													className="whitespace-nowrap"
												>
													<div className="flex flex-col gap-0.5">
														<StatusBadge tone={tone}>{label}</StatusBadge>
														{t.message && (
															<p className="text-fg-secondary text-xs">
																{t.message}
															</p>
														)}
													</div>
												</TableCell>
												<TableCell
													cellLabel="操作"
													className="whitespace-nowrap"
												>
													<div className="flex flex-wrap items-center gap-2">
														{reviewable(t.status) && (
															<Button
																loading={
																	dialog?.kind === "loadingReview" &&
																	dialog.task.id === t.id
																}
																onClick={() => void openReview(t)}
																size="small"
																type={
																	t.status === "review" ? "fill" : "default"
																}
															>
																确认简历
															</Button>
														)}
														{t.status === "failed" && (
															<Button
																icon={RotateCwIcon}
																onClick={() =>
																	actions.decide(t.id, "retry").catch(showError)
																}
																size="small"
															>
																重新解析
															</Button>
														)}
														{t.person_id && (
															<Button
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
						className="pointer-events-auto flex-wrap"
					>
						<Text aria-live="polite">已选 {picked.length} 人</Text>
						<CollectToList people={picked} label="加入寻访清单" />
						{operate && (
							<AddToPool
								people={picked}
								label="加入其他池"
								memberships={selected ? [selected.name] : []}
							/>
						)}
						<ToolbarButton
							render={<Button size="small" type="text" />}
							onClick={() => select([])}
						>
							清空已选
						</ToolbarButton>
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
		</div>
	);
}

function BoardFilter({
	label,
	value,
	options,
	change,
}: {
	label: string;
	value: string;
	options: readonly (readonly [value: string, label: string])[];
	change: (v: string) => void;
}) {
	return (
		<DropdownMenuRoot>
			<DropdownMenuTrigger>
				<FilterButton aria-label={label} active={value !== options[0]?.[0]}>
					{options.find((o) => o[0] === value)?.[1]}
				</FilterButton>
			</DropdownMenuTrigger>
			<DropdownMenuPortal>
				<DropdownMenuPositioner>
					<DropdownMenuPopup>
						{renderDropdownMenuItems([
							{
								type: "radio",
								value,
								options: options.map(([value, label]) => ({ value, label })),
								onValueChange: change,
								closeOnClick: true,
							},
						])}
					</DropdownMenuPopup>
				</DropdownMenuPositioner>
			</DropdownMenuPortal>
		</DropdownMenuRoot>
	);
}
