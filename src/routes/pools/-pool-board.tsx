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
import { useEffect, useEffectEvent, useState } from "react";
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
import { Icon } from "#/components/ui/icon";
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
import type { Decision } from "#/ingestion/decision";
import type { Touch } from "#/ingestion/touch";
import { dots } from "#/lib/format";
import { type OrgNode, orgLabel } from "#/lib/org";
import { selectTalentPool } from "#/lib/talent-pool";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
import {
	StatusBadge,
	type StatusTone,
} from "#/routes/-components/status-badge";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { poll } from "#/routes/-lib/poll";
import type { loadPoolBoard, reviewResume } from "#/server/talent-functions";
import type { PoolSummary } from "#/server/talent-pools";
import { PoolSettings } from "./-pool-settings";
import { ResumeReview } from "./-resume-review";
import { ResumeUpload } from "./-resume-upload";
import { poolSearch } from "./-search";

type Board = Awaited<ReturnType<typeof loadPoolBoard>>;
export type ReviewPayload = Awaited<ReturnType<typeof reviewResume>>;

/** 人才池页面的全部读写动作，由路由接线，设计系统可传样例桩实现完整交互。 */
export type PoolActions = {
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
	const router = useRouter();
	const navigate = useNavigate({ from: "/pools" });
	const { list, q } = board;
	const selected = board.pools.find((pool) => pool.id === board.selected);
	const activePool = target
		? selectTalentPool(board.pools, target.poolId)
		: selected;
	const activeTab = target ? (target.tab ?? "members") : list.tab;
	const [needle, setNeedle] = useSearchDraft(
		target?.q ?? q,
		`${activePool?.id ?? ""}:${activeTab}`,
	);
	const empty = list.table.rows.length === 0;
	const emptyOwnsPrimary = empty && !q && Boolean(selected);
	const [dialog, setDialog] = useState<PoolDialog | null>(null);

	function search(
		pool: string | undefined,
		tab: "members" | "imports",
		page = 1,
		term = q,
	) {
		return poolSearch({ page, poolId: pool, q: term, tab });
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
			!q;
		try {
			if (alreadyShowingImports) await actions.refresh();
			else await navigate({ search: search(poolId, "imports", 1, "") });
		} catch (error) {
			showError(error);
		}
	}

	function openUpload() {
		if (selected) setDialog({ kind: "upload", pool: selected });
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
									<span>{activePool?.name ?? "选择人才池"}</span>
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
														search: search(id, activeTab, 1, ""),
													}),
												options: board.pools.map((p) => ({
													desc: p.org_path
														? orgLabel(p.org_path)
														: "所有登录账号",
													label: p.name,
													value: p.id,
												})),
												type: "radio",
												value: activePool?.id ?? "",
											},
										])}
									</DropdownMenuPopup>
								</DropdownMenuPositioner>
							</DropdownMenuPortal>
						</DropdownMenuRoot>
						{activePool && (
							<Text size="xs" type="tertiary">
								可见范围：
								{activePool.org_path
									? orgLabel(activePool.org_path)
									: "所有登录账号"}
							</Text>
						)}
					</div>

					<div className="flex items-center gap-2">
						{user?.admin && (
							<Button
								disabled={pending}
								icon={Settings2Icon}
								onClick={() => setDialog({ kind: "settings", pool: selected })}
							>
								管理人才池
							</Button>
						)}
						{!emptyOwnsPrimary && (
							<Button
								disabled={pending || !selected}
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
					<SearchBar
						aria-label={
							activeTab === "members"
								? "搜索姓名、公司、岗位或备注"
								: "搜索文件名或状态说明"
						}
						className="max-w-64"
						disabled={!activePool}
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
				</div>
			</div>

			<ListSurface busy={pending}>
				{empty ? (
					!selected ? (
						<Empty
							description="请联系管理员配置人才池或数据范围。"
							icon={FolderOpenIcon}
							size="large"
							title="暂无可访问的人才池"
						/>
					) : q ? (
						<Empty
							action={
								<Button
									disabled={pending}
									onClick={() =>
										void navigate({
											search: search(selected.id, list.tab, 1, ""),
										})
									}
								>
									清除搜索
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
								<Button
									disabled={pending}
									icon={UploadIcon}
									onClick={openUpload}
									type="primary"
								>
									上传简历
								</Button>
							}
							description={
								list.tab === "members"
									? "支持批量上传 PDF 简历，解析后自动去重入池。"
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
										<TableHead>姓名</TableHead>
										<TableHead className="w-[30%]">最近公司 / 岗位</TableHead>
										<TableHead>求职状态</TableHead>
										<TableHead>下次跟进日</TableHead>
										<TableHead>最近接触日期</TableHead>
										<TableHead className="w-[32%]">接触备注</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{list.table.rows.map((m) => {
										const detail = {
											to: "/data/$personId",
											params: { personId: m.personId },
											search: { q: "", page: undefined },
										} as const;
										return (
											<TableRow
												key={m.personId}
												onActivate={() => void router.navigate(detail)}
											>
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
														<Tag size="small">{m.touchIntent}</Tag>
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
													cellLabel="最近接触日期"
													className="whitespace-nowrap text-fg-secondary tabular-nums"
												>
													{m.lastTouchedAt ?? "—"}
												</TableCell>
												<TableCell
													cellLabel="接触备注"
													className="text-fg-secondary"
													title={m.latestNotes || undefined}
												>
													<span className="block max-w-44 truncate sm:max-w-72">
														{m.latestNotes || "—"}
													</span>
												</TableCell>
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
																		search={{ q: "", page: undefined }}
																		to="/data/$personId"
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

			{dialog?.kind === "upload" && (
				<ResumeUpload
					afterClose={(complete) => {
						setDialog(null);
						if (complete) void showImports(dialog.pool.id);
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
