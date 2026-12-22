import { Link, useNavigate } from "@tanstack/react-router";
import { SearchXIcon, ShieldCheckIcon } from "lucide-react";
import { useDeployment } from "#/components/deployment-context";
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
import { Tabs } from "#/components/ui/tabs";
import { TextLink } from "#/components/ui/text-link";
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	AUDIT_LABEL,
	type AuditRow,
	type AuditView,
	auditVia,
} from "#/kernel/audit";
import { dots } from "#/kernel/format";
import type { TablePage } from "#/kernel/paging";
import {
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";
import { accountLabel } from "../../-lib/account-label";
import type { AuditSearch } from "../-search";

const VIEWS: { key: AuditView; label: string }[] = [
	{ key: "operations", label: "用户操作" },
	{ key: "access", label: "资料访问" },
];

function auditSubject(
	row: AuditRow,
	search: AuditSearch,
	canManageTasks: boolean,
) {
	const people = {
		to: "/audit/$eventId",
		params: { eventId: String(row.id) },
		search,
	} as const;
	if (row.action === "workspace-op")
		return {
			label: row.text ?? "—",
			link: row.people > 0 ? people : undefined,
		};
	if (row.people > 0)
		return {
			label: row.personId
				? row.personName || row.personId
				: `查看 ${row.people} 人`,
			link: people,
		};
	if (row.runId !== null && canManageTasks)
		return {
			label: "查看运行记录",
			link: {
				to: "/tasks/$runId",
				params: { runId: String(row.runId) },
			} as const,
		};
	if (row.action === "request-derive" || row.action === "request-review")
		return { label: "请求已受理" };
	if (row.text !== null) return { label: row.text || "无搜索条件" };
	return {
		label:
			accountLabel({ name: row.accountName, username: row.accountUsername }) ||
			"—",
	};
}

export function AuditTable({
	list,
	q,
	view,
	activeView = view,
	targetQuery = q,
	pending = false,
}: {
	list: TablePage<AuditRow>;
	q: string;
	view: AuditView;
	activeView?: AuditView;
	targetQuery?: string;
	pending?: boolean;
}) {
	const { abilities } = useViewerPermissions();
	const { modules } = useDeployment();
	const navigate = useNavigate({ from: "/audit" });
	const [needle, setNeedle] = useSearchDraft(targetQuery, activeView);
	const at = (page: number, text: string, tab = view) => ({
		...listSearch(page, text),
		view: tab === "access" ? ("access" as const) : undefined,
	});
	const search = (text: string) =>
		void navigate({ search: at(1, text, activeView) });
	const hint =
		activeView === "access"
			? modules.pool
				? "搜索操作方、姓名、工号或人才编号"
				: "搜索操作方、姓名或工号"
			: "搜索账号、人员或搜索内容";
	const emptyDescription =
		view === "access"
			? modules.pool
				? "有人查看资料、打开简历，或外部服务领取经历时，会记在这里。"
				: "有人查看资料，或外部服务领取经历时，会记在这里。"
			: `有人${[
					"搜索",
					"查看资料",
					...(modules.sourcing && modules.pool
						? ["维护清单与跟进"]
						: modules.sourcing
							? ["维护寻访清单"]
							: modules.pool
								? ["维护外部人才库与跟进"]
								: []),
					"管理账号或请求运行任务",
				].join("、")}时，会记在这里。`;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<Tabs
					activeKey={activeView}
					className="w-auto"
					items={VIEWS}
					onChange={(v) =>
						void navigate({
							search: at(1, needle, v === "access" ? "access" : "operations"),
						})
					}
				/>
				<SearchBar
					aria-label={hint}
					className="w-72 max-w-full"
					loading={pending}
					onChange={setNeedle}
					onSearch={search}
					placeholder={hint}
					value={needle}
				/>
			</div>
			<ListSurface busy={pending}>
				{!list.rows.length ? (
					<Empty
						action={
							q ? (
								<Button disabled={pending} onClick={() => search("")}>
									清除搜索
								</Button>
							) : undefined
						}
						description={q ? undefined : emptyDescription}
						icon={q ? SearchXIcon : ShieldCheckIcon}
						size="large"
						title={
							q
								? "没有匹配的记录"
								: view === "access"
									? "还没有资料访问记录"
									: "还没有用户操作"
						}
					/>
				) : (
					<Table
						inert={pending}
						narrow="stack"
						footer={
							list.pages > 1 && (
								<TablePager
									table={list}
									pending={pending}
									units={{ row: "条", total: "条" }}
									linkTo={(page, state) => (
										<TablePageLink
											{...state}
											to="/audit"
											search={at(page, q)}
										/>
									)}
								/>
							)
						}
					>
						<TableHeader>
							<TableRow>
								<TableHead>时间</TableHead>
								<TableHead>操作方</TableHead>
								<TableHead>动作</TableHead>
								<TableHead className="w-full">内容</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{list.rows.map((row) => {
								const { label, link } = auditSubject(
									row,
									at(list.page, q),
									abilities["task:manage"],
								);
								return (
									<TableRow
										key={row.id}
										onActivate={link ? () => void navigate(link) : undefined}
									>
										<TableCell
											cellLabel="时间"
											className="whitespace-nowrap text-fg-secondary tabular-nums"
										>
											{row.at}
										</TableCell>
										<TableCell cellLabel="操作方" className="whitespace-nowrap">
											{dots(accountLabel(row), auditVia(row))}
										</TableCell>
										<TableCell cellLabel="动作" className="whitespace-nowrap">
											{AUDIT_LABEL[row.action]}
										</TableCell>
										<TableCell cellSlot="title">
											{link ? (
												<TextLink
													render={<Link {...link} preload={false} />}
													tabIndex={-1}
												>
													{label}
												</TextLink>
											) : (
												label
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
