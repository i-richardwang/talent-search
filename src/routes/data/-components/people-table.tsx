import { Link, useNavigate } from "@tanstack/react-router";
import { SearchXIcon, TableIcon } from "lucide-react";
import type { PersonRow } from "#/capabilities/people/data";
import { useDeployment } from "#/components/deployment-context";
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
import { useViewerPermissions } from "#/components/viewer-permissions";
import { dots } from "#/kernel/format";
import type { TablePage } from "#/kernel/paging";
import { intentOf, roleLine, STATUS_FIELD } from "#/kernel/person-status";
import {
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";

const EMPLOYEE_FIELD = {
	dept: "部门",
	job: "岗位与职级",
	seq: "序列",
} as const;

export function PeopleTable({
	list,
	q,
	targetQuery = q,
	selected,
	pending = false,
	today,
}: {
	list: TablePage<PersonRow>;
	q: string;
	targetQuery?: string;
	selected: string | undefined;
	pending?: boolean;
	today: string;
}) {
	const { abilities } = useViewerPermissions();
	// 不开外部人才库时总库只有在职员工，按任职信息分列。
	const { pool } = useDeployment().modules;
	const searchHint = pool
		? "搜索姓名、工号、公司、部门或岗位"
		: "搜索姓名、工号、部门或岗位";
	const navigate = useNavigate({ from: "/data" });
	const [needle, setNeedle] = useSearchDraft(targetQuery);
	const empty = list.rows.length === 0;
	const search = (needle: string) =>
		void navigate({ search: listSearch(1, needle) });

	return (
		<div className="flex flex-col gap-4">
			<SearchBar
				aria-label={searchHint}
				className="max-w-72"
				loading={pending}
				onChange={setNeedle}
				onSearch={search}
				placeholder={searchHint}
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
								abilities["task:manage"] && (
									<Button render={<Link to="/tasks" />}>去同步</Button>
								)
							}
							description={
								abilities["task:manage"]
									? `在任务页运行一次同步，${pool ? "员工和简历" : "员工"}就会出现在这里。`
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
							{pool ? (
								<TableRow>
									<TableHead>人员</TableHead>
									<TableHead>{STATUS_FIELD.talentType}</TableHead>
									<TableHead>{STATUS_FIELD.intent}</TableHead>
									<TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>
								</TableRow>
							) : (
								<TableRow>
									<TableHead>员工</TableHead>
									<TableHead>{EMPLOYEE_FIELD.dept}</TableHead>
									<TableHead>{EMPLOYEE_FIELD.job}</TableHead>
									<TableHead>{EMPLOYEE_FIELD.seq}</TableHead>
								</TableRow>
							)}
						</TableHeader>
						<TableBody>
							{list.rows.map((row) => {
								const detail = {
									params: { personId: row.personId },
									search: listSearch(list.page, q),
									to: "/data/$personId",
								} as const;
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
											role={pool ? roleLine(row) : (row.empId ?? "")}
										/>
										{pool ? (
											<StatusCells row={row} today={today} />
										) : (
											<EmploymentCells row={row} />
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

function StatusCells({ row, today }: { row: PersonRow; today: string }) {
	return (
		<>
			<TableCell
				cellLabel={STATUS_FIELD.talentType}
				className="whitespace-nowrap text-fg-secondary"
			>
				{row.talentType}
			</TableCell>
			<TableCell cellLabel={STATUS_FIELD.intent} className="whitespace-nowrap">
				<IntentTag intent={intentOf(row)} />
			</TableCell>
			<TableCell
				cellLabel={STATUS_FIELD.nextFollowUp}
				className="whitespace-nowrap"
			>
				{row.talentType === "外部候选人" && (
					<FollowUpDate date={row.nextFollowUpAt} today={today} />
				)}
			</TableCell>
		</>
	);
}

function EmploymentCells({ row }: { row: PersonRow }) {
	return (
		<>
			<TableCell cellLabel={EMPLOYEE_FIELD.dept}>{row.curDept}</TableCell>
			<TableCell cellLabel={EMPLOYEE_FIELD.job}>
				{dots(row.curTitle, row.curLevel)}
			</TableCell>
			<TableCell cellLabel={EMPLOYEE_FIELD.seq} className="whitespace-nowrap">
				{dots(row.curSeqL1, row.curSeqL2)}
			</TableCell>
		</>
	);
}
