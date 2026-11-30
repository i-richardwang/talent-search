import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useState } from "react";
import { applyList, ListEditor } from "#/components/sourcing-list-actions";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Input } from "#/components/ui/input";
import { confirmModal } from "#/components/ui/modal";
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
import { TextLink } from "#/components/ui/text-link";
import { toast } from "#/components/ui/toast";
import { downloadRoster } from "#/lib/export";

import { exportMembers, type loadListBoard } from "#/server/list-functions";
import {
	AdminPage,
	ListSurface,
	useSearchDraft,
} from "../../-components/admin-page";
import { TablePageLink, TablePager } from "../../-components/table-pager";

type Board = NonNullable<Awaited<ReturnType<typeof loadListBoard>>>;
export type ListSearch = {
	q?: string;
	page?: number;
	type?: "在职员工" | "外部候选人";
};
export function ListWorkspace({
	list,
	table,
	external,
	search,
	children,
}: Board & { external: boolean; search: ListSearch; children?: ReactNode }) {
	const navigate = useNavigate({ from: "/lists/$listId" });
	const filter = {
		list: list.id,
		q: search.q ?? "",
		type: external ? search.type : undefined,
	};
	const router = useRouter();
	const [q, setQ] = useSearchDraft(filter.q, list.id);
	const refresh = () => router.invalidate();
	const link = (personId: string) => ({
		to: "/lists/$listId/$personId" as const,
		params: { listId: list.id, personId },
		search,
		resetScroll: false,
	});
	return (
		<AdminPage title={list.name}>
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<TextLink
						render={
							<Link
								to="/lists"
								search={
									list.status === "archived" ? { status: "archived" } : {}
								}
							/>
						}
					>
						寻访清单
					</TextLink>
					<Tag>{list.status === "active" ? "进行中" : "已归档"}</Tag>
					{list.turn && (
						<TextLink
							render={<Link to="/s/$turnId" params={{ turnId: list.turn }} />}
						>
							前往关联搜索 · {list.title}
						</TextLink>
					)}
				</div>
				{list.brief && <p>{list.brief}</p>}
				{list.turn && !list.hasConditions && (
					<p className="text-sm text-fg-secondary">关联搜索尚无有效条件</p>
				)}
				<div className="flex flex-wrap gap-2">
					<ListEditor list={list} done={refresh} />
					<Button
						onClick={async () => {
							if (
								await applyList({
									action: "status",
									list: list.id,
									status: list.status === "active" ? "archived" : "active",
								})
							)
								await refresh();
						}}
					>
						{list.status === "active" ? "归档" : "恢复"}
					</Button>
					<Button
						onClick={() =>
							confirmModal({
								title: "删除这份清单？",
								content:
									"清单及其中的个人备注将被删除，人才档案仍可通过原资料来源查看。",
								okText: "删除",
								onOk: async () => {
									if (await applyList({ action: "delete", list: list.id })) {
										await navigate({ to: "/lists" });
										await refresh();
									}
								},
							})
						}
					>
						删除清单
					</Button>
					<Button
						disabled={!table.total}
						onClick={async () => {
							try {
								const rows = await exportMembers({ data: filter });
								await downloadRoster(
									rows.map((r, i) => ({ ...r, rank: i + 1, evidence: [] })),
									[],
									false,
								);
							} catch {
								toast.error("导出失败，请刷新后重试");
							}
						}}
					>
						导出 Excel
					</Button>
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-3">
				<SearchBar
					aria-label="搜索清单成员"
					placeholder="姓名、部门、公司或个人备注"
					value={q}
					onChange={setQ}
					onSearch={(v) =>
						void navigate({ search: { ...search, q: v, page: undefined } })
					}
				/>
				{external && (
					<Segmented
						aria-label="人才类型"
						value={filter.type ?? "全部"}
						options={["全部", "在职员工", "外部候选人"].map((value) => ({
							value,
							label: value,
						}))}
						onChange={(v) =>
							void navigate({
								search: {
									...search,
									type: v === "外部候选人" || v === "在职员工" ? v : undefined,
									page: undefined,
								},
							})
						}
					/>
				)}
			</div>
			<ListSurface>
				{table.total ? (
					<Table>
						<TableHeader>
							<TableRow>
								{[
									"姓名",
									"部门 / 公司 · 岗位",
									"职级 / 跟进",
									"个人备注",
									"加入日期",
									"",
								].map((h) => (
									<TableHead key={h}>{h}</TableHead>
								))}
							</TableRow>
						</TableHeader>
						<TableBody>
							{table.rows.map((p) => (
								<TableRow
									key={p.personId}
									onActivate={() => void router.navigate(link(p.personId))}
								>
									<TableCell cellSlot="title">
										<TextLink
											render={
												<Link
													{...link(p.personId)}
													preload={false}
													tabIndex={-1}
												/>
											}
										>
											{p.name}
										</TextLink>
									</TableCell>
									<TableCell>
										{[p.dept || p.recentCompany, p.title]
											.filter(Boolean)
											.join(" · ")}
									</TableCell>
									<TableCell>
										{[p.level || p.intent, p.follow]
											.filter(Boolean)
											.join(" · ")}
									</TableCell>
									<TableCell>
										<MemberNote
											key={p.personId + p.note}
											note={p.note}
											save={async (note) => {
												if (
													await applyList({
														action: "note",
														list: list.id,
														person: p.personId,
														note,
													})
												)
													await refresh();
											}}
										/>
									</TableCell>
									<TableCell>{p.added}</TableCell>
									<TableCell>
										<Button
											size="small"
											onClick={() =>
												confirmModal({
													title: `移出「${p.name}」？`,
													content: "该成员在此清单中的备注也会删除。",
													okText: "移出",
													onOk: async () => {
														if (
															await applyList({
																action: "remove",
																list: list.id,
																person: p.personId,
															})
														)
															await refresh();
													},
												})
											}
										>
											移出
										</Button>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				) : (
					<Empty
						title="没有清单成员"
						description="可调整筛选，或从搜索结果与人员档案加入人选。"
					/>
				)}
			</ListSurface>
			{table.pages > 1 && (
				<TablePager
					table={table}
					units={{ row: "人", total: "人" }}
					linkTo={(page, state) => (
						<TablePageLink
							to="/lists/$listId"
							params={{ listId: list.id }}
							search={{ ...search, page }}
							{...state}
						/>
					)}
				/>
			)}
			{children}
		</AdminPage>
	);
}
function MemberNote({
	note,
	save,
}: {
	note: string;
	save: (note: string) => Promise<void>;
}) {
	const [value, setValue] = useState(note);
	return (
		<div className="flex gap-1">
			<Input
				aria-label="个人备注"
				size="small"
				maxLength={500}
				value={value}
				onChange={(e) => setValue(e.target.value)}
			/>
			{value !== note && (
				<Button size="small" onClick={() => save(value)}>
					保存
				</Button>
			)}
		</div>
	);
}
