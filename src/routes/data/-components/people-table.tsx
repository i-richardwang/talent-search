import { Link, useNavigate } from "@tanstack/react-router";
import { SearchXIcon, TableIcon } from "lucide-react";
import {
	CandidateIntentTag,
	FollowUpProgress,
} from "#/components/candidate-status";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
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
import { TextLink } from "#/components/ui/text-link";
import { dots, integer, localDate } from "#/lib/format";
import type { TablePage } from "#/lib/paging";
import type { PersonRow } from "#/server/data";
import {
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";

/**
 * 人员总库表：按姓名、工号或最近公司查找可见人员。普通账号展示业务状态与跟进进度；
 * 管理员额外查看经历段数与待解析段数以便核查语料健康度。
 */
export function PeopleTable({
	list,
	q,
	targetQuery = q,
	selected,
	pending = false,
	admin = false,
}: {
	list: TablePage<PersonRow>;
	q: string;
	targetQuery?: string;
	selected: string | undefined;
	pending?: boolean;
	admin?: boolean;
}) {
	const navigate = useNavigate({ from: "/data" });
	const [needle, setNeedle] = useSearchDraft(targetQuery);
	const empty = list.rows.length === 0;
	const today = localDate(new Date());
	const search = (needle: string) =>
		void navigate({ search: listSearch(1, needle) });

	return (
		<div className="flex flex-col gap-4">
			<SearchBar
				aria-label="搜索姓名、工号或最近公司"
				className="max-w-72"
				loading={pending}
				onChange={setNeedle}
				onSearch={search}
				placeholder="搜索姓名、工号或最近公司"
				value={needle}
			/>
			<ListSurface busy={pending}>
				{empty ? (
					<Empty
						action={
							q ? (
								<Button disabled={pending} onClick={() => search("")}>
									清除搜索
								</Button>
							) : undefined
						}
						description={q ? undefined : "去任务页运行一次同步。"}
						icon={q ? SearchXIcon : TableIcon}
						size="large"
						title={q ? "没有匹配的人" : "还没有人员数据"}
					/>
				) : (
					<Table
						inert={pending}
						footer={
							list.pages > 1 && (
								<TablePager
									linkTo={(page, state) => (
										<TablePageLink
											{...state}
											search={listSearch(page, q)}
											to="/data"
										/>
									)}
									pending={pending}
									table={list}
									units={{ row: "个", total: "人" }}
								/>
							)
						}
						narrow="cards"
					>
						<TableHeader>
							<TableRow>
								<TableHead className="w-[24%]">人员</TableHead>
								<TableHead className="w-[38%]">当前岗位</TableHead>
								<TableHead>状态</TableHead>
								{admin ? (
									<>
										<TableHead className="text-end">经历</TableHead>
										<TableHead className="text-end">待处理</TableHead>
									</>
								) : (
									<TableHead>跟进进度</TableHead>
								)}
							</TableRow>
						</TableHeader>
						<TableBody>
							{list.rows.map((row) => {
								const isExternal = row.talentType === "外部候选人";
								const detail = {
									params: { personId: row.personId },
									search: listSearch(list.page, q),
									to: "/data/$personId",
								} as const;
								const role = isExternal
									? dots(row.recentCompany, row.recentTitle)
									: dots(row.curDept, row.curTitle);
								return (
									<TableRow
										data-state={
											row.personId === selected ? "selected" : undefined
										}
										key={row.personId}
										onActivate={() => void navigate(detail)}
									>
										<TableCell
											cellLabel="人员"
											cellSlot="title"
											className="min-w-36"
										>
											<div className="flex flex-col gap-0.5">
												<TextLink
													render={<Link {...detail} preload={false} />}
													tabIndex={-1}
												>
													{row.name}
												</TextLink>
												<span className="text-fg-tertiary text-xs">
													{row.empId ? (
														<span className="font-mono">{row.empId}</span>
													) : (
														row.talentType
													)}
												</span>
											</div>
										</TableCell>
										<TableCell
											cellLabel="当前岗位"
											className="text-fg-secondary"
										>
											{role || <span className="text-fg-tertiary">—</span>}
										</TableCell>
										<TableCell cellLabel="状态" className="whitespace-nowrap">
											{isExternal ? (
												<CandidateIntentTag
													intent={row.touchIntent || "未触达"}
												/>
											) : (
												<Tag size="small" variant="filled">
													{dots("在职", row.curLevel)}
												</Tag>
											)}
										</TableCell>
										{admin ? (
											<>
												<TableCell
													cellLabel="经历"
													className="whitespace-nowrap text-end tabular-nums"
												>
													{integer(row.segments)}
												</TableCell>
												<TableCell
													cellLabel="待处理"
													className="whitespace-nowrap text-end tabular-nums"
												>
													{row.pending === 0 ? "—" : integer(row.pending)}
												</TableCell>
											</>
										) : (
											<TableCell
												cellLabel="跟进进度"
												className="whitespace-nowrap"
											>
												{isExternal ? (
													<FollowUpProgress
														lastTouchedAt={row.lastTouchedAt}
														nextFollowUpAt={row.nextFollowUpAt}
														today={today}
													/>
												) : (
													<span className="text-fg-tertiary">—</span>
												)}
											</TableCell>
										)}
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				)}
			</ListSurface>
		</div>
	);
}
