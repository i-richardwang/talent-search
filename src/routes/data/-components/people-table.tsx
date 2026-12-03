import { Link, useNavigate } from "@tanstack/react-router";
import { SearchXIcon, TableIcon } from "lucide-react";
import { FollowUpDate, IntentTag } from "#/components/person-status";
import { PersonCell } from "#/components/roster-cells";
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
import type { TablePage } from "#/lib/paging";
import { intentOf, roleLine, STATUS_FIELD } from "#/lib/person-status";
import type { PersonRow } from "#/server/data";
import {
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";

/**
 * 人员总库表：可见人员的台账，按姓名、工号或这一行写出的公司、部门、岗位查找。名字下面一行是 `roleLine`，和别的人员名单一样；
 * 求职意向和下次跟进只属于外部候选人，员工那两格空着。
 *
 * 库里一个人都没有时，管理员去任务页同步；别的账号打不开任务页，只能请管理员同步或给数据范围。
 */
export function PeopleTable({
	list,
	q,
	targetQuery = q,
	selected,
	pending = false,
	admin = false,
	today,
}: {
	list: TablePage<PersonRow>;
	q: string;
	targetQuery?: string;
	selected: string | undefined;
	pending?: boolean;
	admin?: boolean;
	today: string;
}) {
	const navigate = useNavigate({ from: "/data" });
	const [needle, setNeedle] = useSearchDraft(targetQuery);
	const empty = list.rows.length === 0;
	const search = (needle: string) =>
		void navigate({ search: listSearch(1, needle) });

	return (
		<div className="flex flex-col gap-4">
			<SearchBar
				aria-label="搜索姓名、工号、公司、部门或岗位"
				className="max-w-72"
				loading={pending}
				onChange={setNeedle}
				onSearch={search}
				placeholder="搜索姓名、工号、公司、部门或岗位"
				value={needle}
			/>
			<ListSurface busy={pending}>
				{empty ? (
					q ? (
						<Empty
							action={
								<Button disabled={pending} onClick={() => search("")}>
									清除搜索
								</Button>
							}
							icon={SearchXIcon}
							size="large"
							title="没有匹配的人"
						/>
					) : (
						<Empty
							action={
								admin && <Button render={<Link to="/tasks" />}>去同步</Button>
							}
							description={
								admin
									? "在任务页运行一次同步，员工和简历就会出现在这里。"
									: "请联系管理员同步数据，或给你的账号分配数据范围。"
							}
							icon={TableIcon}
							size="large"
							title="人才库里还没有你能看到的人"
						/>
					)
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
						narrow="stack"
					>
						<TableHeader>
							<TableRow>
								<TableHead>人员</TableHead>
								<TableHead>{STATUS_FIELD.talentType}</TableHead>
								<TableHead>{STATUS_FIELD.intent}</TableHead>
								<TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{list.rows.map((row) => {
								const detail = {
									params: { personId: row.personId },
									search: listSearch(list.page, q),
									to: "/data/$personId",
								} as const;
								const intent = intentOf(row);
								const external = row.talentType === "外部候选人";
								return (
									<TableRow
										data-state={
											row.personId === selected ? "selected" : undefined
										}
										key={row.personId}
										onActivate={() => void navigate(detail)}
									>
										<PersonCell
											link={<Link {...detail} preload={false} />}
											name={row.name}
											role={roleLine(row)}
										/>
										<TableCell
											cellLabel={STATUS_FIELD.talentType}
											className="whitespace-nowrap text-fg-secondary"
										>
											{row.talentType}
										</TableCell>
										<TableCell
											cellLabel={STATUS_FIELD.intent}
											className="whitespace-nowrap"
										>
											<IntentTag intent={intent} />
										</TableCell>
										<TableCell
											cellLabel={STATUS_FIELD.nextFollowUp}
											className="whitespace-nowrap"
										>
											{external && (
												<FollowUpDate date={row.nextFollowUpAt} today={today} />
											)}
										</TableCell>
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
