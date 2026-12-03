import { Link, useNavigate } from "@tanstack/react-router";
import { FileUpIcon, RotateCwIcon, SearchXIcon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { StatusBadge, type StatusTone } from "#/components/status-badge";
import { ActionIcon } from "#/components/ui/action-icon";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { FilterSelect } from "#/components/ui/filter-button";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { poll } from "#/routes/-lib/poll";
import { poolSearch } from "#/routes/-lib/pool-search";
import type { PoolView } from "../-lib/pool-view";
import type { PoolActions, PoolBoardData } from "./pool-board";

type Imports = Extract<PoolBoardData["list"], { tab: "imports" }>;

/** 一份简历读到哪一步，画法读 `status-badge.tsx` 的那张表。 */
const IMPORT_STATUS: Record<string, [string, StatusTone]> = {
	queued: ["还在读", "running"],
	processing: ["还在读", "running"],
	review: ["待确认", "interrupted"],
	added: ["已入池", "success"],
	duplicate: ["已在池里", "success"],
	cancelled: ["已放弃", "pending"],
	failed: ["没读出来", "error"],
};

const IMPORT_FILTER_OPTIONS = [
	{ value: "all", label: "不限" },
	{ value: "pending", label: "待确认" },
] as const;

/**
 * 上传过的简历：还在读的、要你确认是谁的、没读出来的，和已经入池的。还有在读的时候
 * 隔两秒取一次，读完就停。
 */
export function PoolImports({
	board,
	imports,
	view,
	actions,
	pending,
}: {
	board: PoolBoardData;
	imports: Imports;
	view: PoolView;
	actions: PoolActions;
	pending: boolean;
}) {
	const navigate = useNavigate({ from: "/pools" });
	const [needle, setNeedle] = useSearchDraft(view.q, "imports");
	const { rows } = imports.table;
	// 看得到不止一个池时，每份简历写上传到了哪个池
	const poolNames =
		board.pools.length > 1
			? new Map(board.pools.map((p) => [p.id, p.name]))
			: null;
	const refresh = useEffectEvent(actions.refresh);
	const reading = imports.hasActiveImports;

	useEffect(() => {
		if (!reading || pending) return;
		return poll(2000, async () => {
			await refresh();
			return true;
		});
	}, [reading, pending]);

	const searchAt = (at: number, q = board.q) =>
		poolSearch({
			page: at,
			pendingOnly: view.pendingOnly,
			q,
			tab: "imports",
		});

	return (
		<>
			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect
					label="状态"
					onChange={(v) =>
						void navigate({
							search: {
								...searchAt(1),
								pendingOnly: v === "pending" ? true : undefined,
							},
						})
					}
					options={IMPORT_FILTER_OPTIONS}
					value={view.pendingOnly ? "pending" : "all"}
				/>
				<div className="ms-auto">
					<SearchBar
						aria-label="找文件名或状态说明"
						expandable
						loading={pending}
						onChange={setNeedle}
						onSearch={(q) => void navigate({ search: searchAt(1, q) })}
						placeholder="文件名或状态说明"
						value={needle}
					/>
				</div>
			</div>
			<ListSurface busy={pending}>
				{rows.length === 0 ? (
					view.q || view.pendingOnly ? (
						<Empty
							action={
								<Button
									disabled={pending}
									render={
										<Link search={poolSearch({ tab: "imports" })} to="/pools" />
									}
								>
									{view.q ? "清除搜索" : "看全部"}
								</Button>
							}
							icon={SearchXIcon}
							size="large"
							title={view.q ? "没有找到这份简历" : "没有要确认的简历"}
						/>
					) : (
						<Empty
							description="在人才池上传简历后，还在读的和要你确认的都会列在这里。"
							icon={FileUpIcon}
							size="large"
							title="还没有上传过简历"
						/>
					)
				) : (
					<Table
						aria-label="上传的简历"
						footer={
							imports.table.pages > 1 && (
								<TablePager
									linkTo={(at, state) => (
										<TablePageLink
											{...state}
											search={searchAt(at)}
											to="/pools"
										/>
									)}
									pending={pending}
									table={imports.table}
									units={{ row: "份", total: "份" }}
								/>
							)
						}
						inert={pending}
						narrow="stack"
					>
						<TableHeader>
							<TableRow>
								<TableHead className="w-full">简历</TableHead>
								{poolNames && <TableHead>人才池</TableHead>}
								<TableHead>状态</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((t) => {
								const [label, tone] = IMPORT_STATUS[t.status] ?? [
									t.status,
									"pending",
								];
								return (
									<TableRow key={t.id}>
										<TableCell cellSlot="title" fill>
											<div className="flex min-w-0 flex-col">
												<Text ellipsis={{ tooltip: true }}>{t.filename}</Text>
												{t.message && (
													<Text
														ellipsis={{ tooltip: true }}
														size="xs"
														type="secondary"
													>
														{t.message}
													</Text>
												)}
											</div>
										</TableCell>
										{poolNames && (
											<TableCell
												cellLabel="人才池"
												className="whitespace-nowrap"
											>
												{poolNames.get(t.pool_id)}
											</TableCell>
										)}
										<TableCell cellLabel="状态" className="whitespace-nowrap">
											<StatusBadge tone={tone}>{label}</StatusBadge>
										</TableCell>
										<TableCell
											cellSlot="extra"
											className="whitespace-nowrap text-end"
										>
											<div className="inline-flex items-center justify-end gap-1">
												{(t.status === "review" || t.status === "failed") && (
													<Button
														render={
															<Link
																params={{ taskId: t.id }}
																to="/pools/imports/$taskId"
															/>
														}
														size="small"
														type="fill"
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
																.catch((error: unknown) =>
																	toast.error(
																		error instanceof Error
																			? error.message
																			: "没能再读一次",
																	),
																)
														}
														size="small"
														title="再读一次"
													/>
												)}
												{t.person_id && (
													<Button
														render={
															<Link
																params={{ personId: t.person_id }}
																preload={false}
																resetScroll={false}
																search={searchAt(imports.table.page)}
																to="/pools/$personId"
															/>
														}
														size="small"
														type="text-secondary"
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
					</Table>
				)}
			</ListSurface>
		</>
	);
}
