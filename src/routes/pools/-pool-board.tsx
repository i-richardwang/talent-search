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
	Settings2Icon,
	UploadIcon,
	UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Block } from "#/components/ui/block";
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
import { Modal } from "#/components/ui/modal";
import { Segmented } from "#/components/ui/segmented";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
	TableSkeletonRows,
} from "#/components/ui/table";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { TextLink } from "#/components/ui/text-link";
import { toast } from "#/components/ui/toast";
import type { Decision } from "#/ingestion/decision";
import type { Touch } from "#/ingestion/touch";
import { dots } from "#/lib/format";
import type { OrgNode } from "#/lib/org";
import {
	StatusBadge,
	type StatusTone,
} from "#/routes/-components/status-badge";
import { TablePager } from "#/routes/-components/table-pager";
import type { loadPoolBoard, reviewResume } from "#/server/talent-functions";
import { PoolSettings } from "./-pool-settings";
import { ResumeReview } from "./-resume-review";
import { ResumeUpload } from "./-resume-upload";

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

type ReviewDialog = {
	id: string;
	filename: string;
	message: string;
	value: ReviewPayload;
};

export function PoolBoard({
	board,
	actions,
	pending = false,
}: {
	board: Board;
	actions: PoolActions;
	pending?: boolean;
}) {
	const { user } = useLoaderData({ from: "__root__" });
	const router = useRouter();
	const navigate = useNavigate({ from: "/pools" });
	const selected = board.pools.find((p) => p.id === board.selected);
	const { list } = board;
	const tasks = list.tab === "imports" ? list.table : null;
	const [uploadOpen, setUploadOpen] = useState(false);
	const [manageOpen, setManageOpen] = useState(false);

	function search(
		pool: string | undefined,
		tab: "members" | "imports",
		page = 1,
	) {
		return {
			poolId: pool,
			tab: tab === "imports" ? ("imports" as const) : undefined,
			page: page === 1 ? undefined : page,
		};
	}

	const [review, setReview] = useState<ReviewDialog | null>(null);
	// 关闭动画播完前保留上一帧内容，避免弹窗退场闪空壳
	const [shownReview, setShownReview] = useState<ReviewDialog | null>(null);
	if (review && review !== shownReview) setShownReview(review);

	const requested = useRef<string | null>(null);
	const importing = tasks?.rows.some(
		(t) => t.status === "queued" || t.status === "processing",
	);
	const onPoll = useEffectEvent(() => {
		void actions.refresh();
	});

	useEffect(() => {
		if (!importing) return;
		const timer = setInterval(onPoll, 2000);
		return () => clearInterval(timer);
	}, [importing]);

	function closeReview() {
		requested.current = null;
		setReview(null);
	}

	async function openReview(task: {
		id: string;
		filename: string;
		message: string;
	}) {
		requested.current = task.id;
		try {
			const value = await actions.review(task.id);
			if (requested.current === task.id)
				setReview({
					id: task.id,
					filename: task.filename,
					message: task.message,
					value,
				});
		} catch (e) {
			showError(e);
		}
	}

	async function resolveTask(id: string, choice: Decision | "retry") {
		try {
			await actions.decide(id, choice);
			if (requested.current === id) closeReview();
		} catch (e) {
			showError(e);
		}
	}

	const reviewActive =
		review !== null &&
		Boolean(
			tasks?.rows.some((t) => t.id === review.id && reviewable(t.status)),
		);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex flex-wrap items-center gap-2.5">
						<DropdownMenuRoot>
							<DropdownMenuTrigger>
								<Button icon={FolderOpenIcon}>
									<span>{selected?.name ?? "选择人才池"}</span>
									<Icon
										className="text-fg-tertiary"
										icon={ChevronDownIcon}
										size={14}
									/>
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuPortal>
								<DropdownMenuPositioner align="start">
									<DropdownMenuPopup>
										{renderDropdownMenuItems([
											{
												type: "radio",
												value: selected?.id ?? "",
												onValueChange: (id) =>
													void navigate({ search: search(id, list.tab) }),
												options: board.pools.map((p) => ({
													value: p.id,
													label: p.name,
													extra: p.org_path ?? "所有登录账号",
												})),
											},
										])}
									</DropdownMenuPopup>
								</DropdownMenuPositioner>
							</DropdownMenuPortal>
						</DropdownMenuRoot>
						{selected && (
							<Text size="xs" type="tertiary">
								可见范围：{selected.org_path ?? "所有登录账号"}
							</Text>
						)}
					</div>

					<div className="flex items-center gap-2">
						{user?.admin && (
							<Button icon={Settings2Icon} onClick={() => setManageOpen(true)}>
								管理人才池
							</Button>
						)}
						<Button
							disabled={!selected}
							icon={UploadIcon}
							onClick={() => setUploadOpen(true)}
							type="primary"
						>
							上传简历
						</Button>
					</div>
				</div>

				<div>
					<Segmented
						aria-label="人才池视图"
						onChange={(tab) =>
							void navigate({ search: search(selected?.id, tab) })
						}
						options={[
							{ value: "members", label: "池内候选人" },
							{ value: "imports", label: "我的导入记录" },
						]}
						value={list.tab}
					/>
				</div>
			</div>

			<Block className="overflow-hidden" variant="outlined">
				{list.table.rows.length === 0 && !pending ? (
					<Empty
						action={
							selected && (
								<Button
									icon={UploadIcon}
									onClick={() => setUploadOpen(true)}
									type="primary"
								>
									上传简历
								</Button>
							)
						}
						description="支持批量上传 PDF 简历，解析后自动去重入池。"
						icon={list.tab === "members" ? UsersIcon : FileUpIcon}
						size="large"
						title={
							list.tab === "members" ? "池内还没有候选人" : "还没有导入记录"
						}
					/>
				) : (
					<Table
						aria-label={list.tab === "members" ? "池内候选人" : "我的导入记录"}
						busy={pending}
						footer={
							list.table.pages > 1 && (
								<TablePager
									linkTo={(page) => (
										<Link
											search={search(selected?.id, list.tab, page)}
											to="/pools"
										/>
									)}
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
									{pending ? (
										<TableSkeletonRows
											columns={6}
											rows={Math.max(list.table.rows.length, 1)}
										/>
									) : (
										list.table.rows.map((m) => {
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
										})
									)}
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
									{pending ? (
										<TableSkeletonRows
											columns={3}
											rows={Math.max(list.table.rows.length, 1)}
										/>
									) : (
										list.table.rows.map((t) => {
											const [label, tone] = statuses[t.status] ?? [
												t.status,
												"pending",
											];
											return (
												<TableRow key={t.id}>
													<TableCell cellSlot="title">{t.filename}</TableCell>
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
																	onClick={() => openReview(t)}
																	size="small"
																	type={
																		t.status === "review"
																			? "primary"
																			: "default"
																	}
																>
																	确认简历
																</Button>
															)}
															{t.status === "failed" && (
																<Button
																	icon={RotateCwIcon}
																	onClick={() => resolveTask(t.id, "retry")}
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
										})
									)}
								</TableBody>
							</>
						)}
					</Table>
				)}
			</Block>

			<Modal
				className="max-w-lg"
				flush
				noFooter
				onCancel={() => setUploadOpen(false)}
				open={uploadOpen && Boolean(selected)}
				title={selected ? `上传简历 · ${selected.name}` : "上传简历"}
			>
				{selected && (
					<ResumeUpload
						key={selected.id}
						onCancel={() => setUploadOpen(false)}
						onUpload={actions.upload}
						onUploaded={async (id) => {
							setUploadOpen(false);
							await navigate({ search: search(id, "imports") });
							await actions.refresh();
						}}
						selected={selected}
					/>
				)}
			</Modal>

			{user?.admin && (
				<Modal
					className="max-w-md"
					flush
					noFooter
					onCancel={() => setManageOpen(false)}
					open={manageOpen}
					title="管理人才池"
				>
					<PoolSettings
						key={selected?.id ?? "new"}
						loadOrgs={actions.orgs}
						onCancel={() => setManageOpen(false)}
						onDone={() => setManageOpen(false)}
						onSave={actions.savePool}
						selected={selected}
					/>
				</Modal>
			)}

			<Modal
				afterClose={() => setShownReview(null)}
				className="max-w-(--container-page)"
				flush
				noFooter
				onCancel={closeReview}
				open={reviewActive}
				title={`确认简历 · ${shownReview?.filename ?? ""}`}
			>
				{shownReview && (
					<ResumeReview
						candidates={shownReview.value.candidates}
						initial={shownReview.value.draft}
						initialTouch={shownReview.value.touch}
						key={shownReview.id}
						notice={shownReview.message}
						onDecision={(choice) => resolveTask(shownReview.id, choice)}
						taskId={shownReview.id}
					/>
				)}
			</Modal>
		</div>
	);
}
