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
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { rangeNote } from "#/kernel/visibility";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import {
	type CandidateSearch,
	candidateSearch,
} from "#/routes/-lib/candidate-search";
import { poll } from "#/routes/-lib/poll";
import type { CandidateActions, CandidateBoardData } from "./candidate-board";

type Imports = Extract<CandidateBoardData["list"], { tab: "imports" }>;

const IMPORT_STATUS: Record<string, [string, StatusTone]> = {
	queued: ["还在读", "running"],
	processing: ["还在读", "running"],
	review: ["待确认", "interrupted"],
	added: ["已入库", "success"],
	duplicate: ["之前已入库", "success"],
	cancelled: ["已放弃", "pending"],
	failed: ["没读出来", "error"],
};

const IMPORT_FILTER_OPTIONS = [
	{ value: "all", label: "不限" },
	{ value: "pending", label: "待确认" },
] as const;

export function CandidateImports({
	board,
	imports,
	search,
	actions,
	pending,
}: {
	board: CandidateBoardData;
	imports: Imports;
	search: CandidateSearch;
	actions: CandidateActions;
	pending: boolean;
}) {
	const navigate = useNavigate({ from: "/candidates" });
	const [needle, setNeedle] = useSearchDraft(board.q, "imports");
	const { rows } = imports.table;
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
		candidateSearch({
			page: at,
			pendingOnly: search.pendingOnly,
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
					value={search.pendingOnly ? "pending" : "all"}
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
					board.q || search.pendingOnly ? (
						<Empty
							action={
								<Button
									disabled={pending}
									render={
										<Link
											search={candidateSearch({ tab: "imports" })}
											to="/candidates"
										/>
									}
								>
									{board.q ? "清除搜索" : "看全部"}
								</Button>
							}
							icon={SearchXIcon}
							size="large"
							title={board.q ? "没有找到这份简历" : "没有要确认的简历"}
						/>
					) : (
						<Empty
							description="上传简历后，还在读的和要你确认的都会列在这里。"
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
											to="/candidates"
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
								const note = rangeNote({
									visibility: t.visibility,
									orgPath: t.org_path,
								});
								return (
									<TableRow key={t.id}>
										<TableCell cellSlot="title" fill>
											<div className="flex min-w-0 flex-col">
												<span className="flex min-w-0 items-center gap-1.5">
													<Text ellipsis={{ tooltip: true }}>{t.filename}</Text>
													{note && (
														<Tag className="shrink-0" size="small">
															{note}
														</Tag>
													)}
												</span>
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
																to="/candidates/imports/$taskId"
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
																to="/candidates/$personId"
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
