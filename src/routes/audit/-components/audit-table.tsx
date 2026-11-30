import { useNavigate } from "@tanstack/react-router";
import { SearchXIcon, ShieldCheckIcon } from "lucide-react";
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
import type { AuditAction } from "#/lib/audit";
import { dots } from "#/lib/format";
import type { TablePage } from "#/lib/paging";
import type { AuditRow } from "#/server/audit";
import {
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";

const ACTION_TEXT: Record<AuditAction, string> = {
	search: "搜索",
	"resume-preview": "预览简历",
	"resume-download": "下载简历",
	"talent-add": "导入候选人",
	"talent-link": "关联候选人",
	"talent-remove": "移出人才池",
	"derive-read": "读取待解析经历",
	view: "查看",
	export: "导出",
	"create-account": "新建账号",
	"reset-password": "重置密码",
	"grant-admin": "设为管理员",
	"revoke-admin": "取消管理员",
	"disable-account": "停用账号",
	"enable-account": "恢复账号",
	"set-scope": "改数据范围",
};

function subject(row: AuditRow): string {
	if (row.text !== null) return row.text || "无搜索条件";
	if (row.personId !== null) return dots(row.personId, row.personName);
	return dots(row.accountName, row.accountUsername);
}

/**
 * 审计页的内容：按账号、人或搜索内容找，和操作记录那张表。`pending` 是换词或翻页后新的
 * 一页还没取回，已加载的表保持原样。
 */
export function AuditTable({
	list,
	q,
	targetQuery = q,
	pending = false,
}: {
	list: TablePage<AuditRow>;
	q: string;
	targetQuery?: string;
	pending?: boolean;
}) {
	const navigate = useNavigate({ from: "/audit" });
	const [needle, setNeedle] = useSearchDraft(targetQuery);
	const empty = list.rows.length === 0;
	const search = (needle: string) =>
		void navigate({ search: listSearch(1, needle) });

	return (
		<div className="flex flex-col gap-4">
			<SearchBar
				aria-label="搜索账号、工号、姓名或搜索内容"
				className="max-w-60"
				loading={pending}
				onChange={setNeedle}
				onSearch={search}
				placeholder="搜索账号、工号、姓名或搜索内容"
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
						icon={q ? SearchXIcon : ShieldCheckIcon}
						size="large"
						title={q ? "没有匹配的记录" : "还没有操作记录"}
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
											to="/audit"
										/>
									)}
									pending={pending}
									table={list}
									units={{ row: "条", total: "条" }}
								/>
							)
						}
						narrow="cards"
					>
						<TableHeader>
							<TableRow>
								<TableHead>时间</TableHead>
								<TableHead>账号</TableHead>
								<TableHead>动作</TableHead>
								<TableHead className="w-full">内容</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{list.rows.map((row) => (
								<TableRow key={row.id}>
									<TableCell
										cellLabel="时间"
										className="whitespace-nowrap text-fg-secondary tabular-nums"
									>
										{row.at}
									</TableCell>
									<TableCell cellSlot="title" className="whitespace-nowrap">
										{dots(row.name, row.username)}
									</TableCell>
									<TableCell cellLabel="动作" className="whitespace-nowrap">
										{ACTION_TEXT[row.action]}
									</TableCell>
									<TableCell cellLabel="内容" className="text-fg-secondary">
										{subject(row)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</ListSurface>
		</div>
	);
}
