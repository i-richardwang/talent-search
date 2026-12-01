import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { MoreHorizontalIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { applyList, ListEditor } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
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
import { downloadRoster, EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { dots } from "#/lib/format";
import { LIST_STATUS_LABEL } from "#/lib/sourcing-list";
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
	const [changing, setChanging] = useState(false);
	async function toggleStatus() {
		setChanging(true);
		try {
			const status = list.status === "active" ? "archived" : "active";
			if (await applyList({ action: "status", list: list.id, status })) {
				toast.success(status === "archived" ? "已归档清单" : "已恢复清单");
				await refresh();
			}
		} finally {
			setChanging(false);
		}
	}
	async function exportRoster() {
		if (table.total > EXPORT_MAX) {
			toast.error(EXPORT_LIMIT_HINT);
			return;
		}
		try {
			const rows = await exportMembers({ data: filter });
			await downloadRoster(
				rows.map((r, i) => ({ ...r, rank: i + 1, evidence: [] })),
				[],
				false,
				list.name,
			);
			toast.success(`已导出 ${rows.length} 人的名单`);
		} catch (error) {
			toast.error(
				error instanceof Error && error.message === EXPORT_LIMIT_HINT
					? EXPORT_LIMIT_HINT
					: "导出失败，请刷新后重试",
			);
		}
	}
	function confirmDelete() {
		confirmModal({
			title: "删除这份清单？",
			content: "清单及其中的个人备注将被删除，人才档案仍可通过原资料来源查看。",
			okText: "删除",
			onOk: async () => {
				if (
					await applyList({
						action: "delete",
						list: list.id,
					})
				) {
					toast.success("已删除清单");
					await navigate({ to: "/lists" });
					await refresh();
				}
			},
		});
	}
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
					<Tag>{LIST_STATUS_LABEL[list.status]}</Tag>
					{list.turn && (
						<span
							className="min-w-0 truncate text-sm text-fg-secondary"
							title={list.title}
						>
							关联搜索 · {list.title}
						</span>
					)}
				</div>
				{list.brief && <p>{list.brief}</p>}
				{list.turn && !list.hasConditions && (
					<p className="text-sm text-fg-secondary">关联搜索尚无有效条件</p>
				)}
				<div className="flex flex-wrap gap-2">
					{list.turn && (
						<Button
							type="primary"
							render={<Link to="/s/$turnId" params={{ turnId: list.turn }} />}
						>
							前往关联搜索
						</Button>
					)}
					<ListEditor list={list} done={refresh} />
					<Button
						type={list.turn ? "default" : "primary"}
						disabled={!table.total}
						onClick={exportRoster}
					>
						导出 Excel
					</Button>
					<DropdownMenuRoot>
						<DropdownMenuTrigger>
							<ActionIcon
								icon={MoreHorizontalIcon}
								disabled={changing}
								title="更多清单操作"
							/>
						</DropdownMenuTrigger>
						<DropdownMenuPortal>
							<DropdownMenuPositioner align="end">
								<DropdownMenuPopup>
									{renderDropdownMenuItems([
										{
											key: "status",
											label: list.status === "active" ? "归档" : "恢复",
											onClick: toggleStatus,
										},
										{
											key: "delete",
											label: "删除清单",
											danger: true,
											onClick: confirmDelete,
										},
									])}
								</DropdownMenuPopup>
							</DropdownMenuPositioner>
						</DropdownMenuPortal>
					</DropdownMenuRoot>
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
									<TableCell cellLabel="姓名" cellSlot="title">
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
									<TableCell
										cellLabel="部门 / 公司 · 岗位"
										className="text-fg-secondary"
									>
										{dots(p.dept || p.recentCompany, p.title)}
									</TableCell>
									<TableCell
										cellLabel="职级 / 跟进"
										className="whitespace-nowrap text-fg-secondary tabular-nums"
									>
										{dots(p.level || p.intent, p.follow)}
									</TableCell>
									<TableCell cellLabel="个人备注">
										<MemberNote
											note={p.note}
											save={async (note) => {
												if (
													await applyList({
														action: "note",
														list: list.id,
														person: p.personId,
														note,
													})
												) {
													await refresh();
													toast.success("已保存个人备注");
													return true;
												}
												return false;
											}}
										/>
									</TableCell>
									<TableCell
										cellLabel="加入日期"
										className="whitespace-nowrap text-fg-secondary tabular-nums"
									>
										{p.added}
									</TableCell>
									<TableCell cellLabel="操作" cellSlot="extra">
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
														) {
															toast.success("已移出清单");
															await refresh();
														}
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
	save: (note: string) => Promise<boolean>;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	async function submit() {
		if (saving || draft === null) return;
		if (draft === note) {
			setDraft(null);
			return;
		}
		setSaving(true);
		try {
			if (await save(draft)) setDraft(null);
		} finally {
			setSaving(false);
		}
	}
	if (draft === null)
		return (
			<Button
				size="small"
				type="text"
				onClick={() => setDraft(note)}
				className={note ? "text-start" : "text-fg-tertiary"}
			>
				<span className="block max-w-48 truncate" title={note || undefined}>
					{note || "添加备注"}
				</span>
			</Button>
		);
	return (
		<Input
			aria-label="个人备注"
			autoFocus
			size="small"
			maxLength={500}
			value={draft}
			readOnly={saving}
			onChange={(e) => setDraft(e.target.value)}
			onBlur={submit}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing || saving) return;
				if (e.key === "Escape") {
					e.stopPropagation();
					setDraft(null);
				}
				if (e.key === "Enter") {
					e.preventDefault();
					e.currentTarget.blur();
				}
			}}
		/>
	);
}
