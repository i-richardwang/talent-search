import { Link, useNavigate } from "@tanstack/react-router";
import { ListRestartIcon, SearchXIcon, TagsIcon } from "lucide-react";
import type { TermEntry } from "#/capabilities/corpus/terms";
import { StatusBadge } from "#/components/status-badge";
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
import { integer } from "#/kernel/format";
import type { TablePage } from "#/kernel/paging";
import type { Rejudge } from "#/kernel/task";
import {
	ListSurface,
	listSearch,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";

type View = "terms" | "excluded";
const VIEWS: { label: string; key: View }[] = [
	{ label: "标签", key: "terms" },
	{ label: "不是能力", key: "excluded" },
];

export function TermTable({
	table,
	q,
	excluded,
	activeExcluded = excluded,
	targetQuery = q,
	selected,
	pending = false,
	rejudge,
}: {
	table: TablePage<TermEntry>;
	q: string;
	excluded: boolean;
	activeExcluded?: boolean;
	targetQuery?: string;
	selected: string | undefined;
	pending?: boolean;
	rejudge?: (scope: Rejudge) => void;
}) {
	const navigate = useNavigate({ from: "/terms" });
	const [needle, setNeedle] = useSearchDraft(
		targetQuery,
		activeExcluded ? "excluded" : "terms",
	);
	const switching = pending || activeExcluded !== excluded;
	const empty = table.rows.length === 0;
	const at = (page: number, needle: string, view = excluded) => ({
		...listSearch(page, needle),
		excluded: view || undefined,
	});
	const search = (needle: string) =>
		void navigate({ search: at(1, needle, activeExcluded) });

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				{rejudge && (
					<Tabs
						activeKey={activeExcluded ? "excluded" : "terms"}
						className="w-auto"
						items={VIEWS}
						onChange={(view) =>
							void navigate({ search: at(1, "", view === "excluded") })
						}
					/>
				)}
				<SearchBar
					aria-label={activeExcluded ? "搜索不是能力的词" : "搜索标签"}
					className="w-72 max-w-full"
					loading={pending}
					onChange={setNeedle}
					onSearch={search}
					placeholder={activeExcluded ? "搜索词" : "搜索标签、写法或所属的标签"}
					value={needle}
				/>
				{rejudge && !q && table.total > 0 && (
					<Button
						className="ms-auto"
						disabled={switching}
						icon={ListRestartIcon}
						onClick={() => rejudge({ scope: excluded ? "excluded" : "all" })}
					>
						全部重新判定
					</Button>
				)}
			</div>
			<ListSurface busy={pending}>
				{empty ? (
					<Empty
						action={
							q ? (
								<Button
									disabled={pending}
									onClick={() => void navigate({ search: at(1, "") })}
								>
									清除搜索
								</Button>
							) : undefined
						}
						description={
							q
								? undefined
								: excluded
									? "整理时判成不是一项能力的词会列在这里，它们不出现在筛选和候选词里。"
									: "简历里写到的技能和岗位会作为标签列在这里，连同它们的其他写法。"
						}
						icon={q ? SearchXIcon : TagsIcon}
						size="large"
						title={
							q
								? excluded
									? "没有匹配的词"
									: "没有匹配的标签"
								: excluded
									? "没有判成不是能力的词"
									: "还没有标签"
						}
					/>
				) : (
					<Table
						inert={pending}
						footer={
							table.pages > 1 && (
								<TablePager
									linkTo={(page, state) => (
										<TablePageLink
											{...state}
											search={at(page, q)}
											to="/terms"
										/>
									)}
									pending={pending}
									table={table}
									units={{ row: "项", total: "项" }}
								/>
							)
						}
						narrow="stack"
					>
						<TableHeader>
							<TableRow>
								<TableHead>{excluded ? "词" : "标签"}</TableHead>
								<TableHead className="text-end">人数</TableHead>
								{!excluded && (
									<>
										<TableHead>属于</TableHead>
										<TableHead className="w-full">其他写法</TableHead>
									</>
								)}
							</TableRow>
						</TableHeader>
						<TableBody>
							{table.rows.map((e) => {
								const detail = {
									params: { word: e.canonical },
									search: at(table.page, q),
									to: "/terms/$word",
								} as const;
								return (
									<TableRow
										data-state={
											e.canonical === selected ? "selected" : undefined
										}
										key={e.canonical}
										onActivate={() => void navigate(detail)}
									>
										{/* 整行已可键盘聚焦；此处链接仅支持中键/右键打开，不重复占 Tab 焦点 */}
										<TableCell cellSlot="title" className="whitespace-nowrap">
											<TextLink render={<Link {...detail} />} tabIndex={-1}>
												{e.canonical}
											</TextLink>
											{rejudge && e.pending && (
												<span className="ms-2 inline-flex align-middle">
													<StatusBadge tone="pending">等待判定</StatusBadge>
												</span>
											)}
										</TableCell>
										<TableCell
											cellLabel="人数"
											className="whitespace-nowrap text-end tabular-nums"
										>
											{integer(e.people)}
										</TableCell>
										{!excluded && (
											<>
												<TableCell
													cellLabel="属于"
													className="whitespace-nowrap text-fg-secondary"
												>
													{e.parent ?? "—"}
												</TableCell>
												<TableCell
													cellLabel="其他写法"
													className="text-fg-secondary"
												>
													{e.aliases.length ? e.aliases.join("、") : "—"}
												</TableCell>
											</>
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
