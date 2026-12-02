import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	MoreHorizontalIcon,
	PencilLineIcon,
	SearchXIcon,
	UsersIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	CandidateIntentTag,
	FOLLOW_FILTER_OPTIONS,
	FollowUpProgress,
	INTENT_FILTER_OPTIONS,
	SelectFilter,
} from "#/components/candidate-status";
import { NewPersonTouch } from "#/components/person-touches";
import { usePoolPermissions } from "#/components/pool-permissions";
import { applyList, ListEditor } from "#/components/sourcing-list-actions";
import { ActionIcon } from "#/components/ui/action-icon";
import { Breadcrumb } from "#/components/ui/breadcrumb";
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
import { FilterPills } from "#/components/ui/filter-pills";
import { Icon } from "#/components/ui/icon";
import { Input } from "#/components/ui/input";
import { confirmModal, Modal, ModalBody } from "#/components/ui/modal";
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
import { toast } from "#/components/ui/toast";
import { Tooltip } from "#/components/ui/tooltip";
import { downloadRoster, EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { dots, localDate } from "#/lib/format";
import { LIST_STATUS_LABEL, type ListSort } from "#/lib/sourcing-list";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";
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
	intent?: IntentFilter;
	follow?: FollowFilter;
	sort?: ListSort;
};

const LIST_SORT_OPTIONS: readonly (readonly [ListSort, string])[] = [
	["added", "按加入时间"],
	["follow", "跟进日从早到晚"],
	["recent", "联系日从新到旧"],
];

const MEMBER_TYPE_OPTIONS = [
	{ value: "全部", label: "全部" },
	{ value: "在职员工", label: "在职员工" },
	{ value: "外部候选人", label: "外部候选人" },
] as const;

export function ListWorkspace({
	list,
	table,
	external,
	search,
	today,
	children,
}: Board & {
	external: boolean;
	search: ListSearch;
	today?: string;
	children?: ReactNode;
}) {
	const navigate = useNavigate({ from: "/lists/$listId" });
	const currentDay = today ?? localDate(new Date());
	const showExternalFilters = external && search.type !== "在职员工";
	const filter = {
		list: list.id,
		q: search.q ?? "",
		type: external ? search.type : undefined,
		intent: showExternalFilters ? search.intent : undefined,
		follow: showExternalFilters ? search.follow : undefined,
		sort: external ? search.sort : undefined,
		today: currentDay,
	};
	const router = useRouter();
	const { operate } = usePoolPermissions();
	const [q, setQ] = useSearchDraft(filter.q, list.id);
	const refresh = () => router.invalidate();
	const [changing, setChanging] = useState(false);
	const [editing, setEditing] = useState(false);
	const [contact, setContact] = useState<{
		personId: string;
		name: string;
	} | null>(null);

	function updateSearch(patch: Partial<ListSearch>) {
		void navigate({
			search: {
				...search,
				...patch,
				page: undefined,
			},
		});
	}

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

	function confirmRemove(personId: string, name: string) {
		confirmModal({
			title: `移出「${name}」？`,
			content: "该成员在此清单中的备注也会删除。",
			okText: "移出",
			onOk: async () => {
				if (
					await applyList({
						action: "remove",
						list: list.id,
						person: personId,
					})
				) {
					toast.success("已移出清单");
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
	const filtered = Boolean(
		filter.q || filter.type || filter.intent || filter.follow,
	);

	return (
		<AdminPage
			leadingAction={
				<Breadcrumb
					className="ms-1.5"
					items={[
						{
							key: "lists",
							label: "寻访清单",
							render: (
								<Link
									search={
										list.status === "archived" ? { status: "archived" } : {}
									}
									to="/lists"
								/>
							),
						},
						{
							key: "current",
							label: (
								<span className="inline-flex min-w-0 items-center gap-2">
									<span className="truncate">{list.name}</span>
									{list.status === "archived" && (
										<Tag size="small">{LIST_STATUS_LABEL.archived}</Tag>
									)}
								</span>
							),
						},
					]}
				/>
			}
			right={
				<div className="flex items-center gap-2">
					<Button disabled={!table.total} onClick={exportRoster} type="fill">
						导出 Excel
					</Button>
					{list.turn && (
						<Tooltip title={list.title}>
							<Button
								render={<Link params={{ turnId: list.turn }} to="/s/$turnId" />}
								type="primary"
							>
								前往关联搜索
							</Button>
						</Tooltip>
					)}
					<DropdownMenuRoot>
						<DropdownMenuTrigger>
							<ActionIcon
								disabled={changing}
								icon={MoreHorizontalIcon}
								size="header"
								title="更多清单操作"
							/>
						</DropdownMenuTrigger>
						<DropdownMenuPortal>
							<DropdownMenuPositioner align="end">
								<DropdownMenuPopup>
									{renderDropdownMenuItems([
										{
											key: "edit",
											label: "编辑清单",
											onClick: () => setEditing(true),
										},
										{
											key: "status",
											label: list.status === "active" ? "归档清单" : "恢复清单",
											onClick: toggleStatus,
										},
										{ type: "divider" },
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
			}
			title={null}
		>
			{list.brief && <p className="text-fg-secondary text-sm">{list.brief}</p>}

			<div className="flex flex-wrap items-center gap-2">
				{external && (
					<FilterPills
						aria-label="成员类型"
						onChange={(v) => {
							const nextType =
								v === "外部候选人" || v === "在职员工" ? v : undefined;
							updateSearch({
								type: nextType,
								intent: nextType === "在职员工" ? undefined : search.intent,
								follow: nextType === "在职员工" ? undefined : search.follow,
							});
						}}
						options={MEMBER_TYPE_OPTIONS}
						value={filter.type ?? "全部"}
					/>
				)}
				{showExternalFilters && (
					<>
						<span aria-hidden className="h-3.5 w-px bg-border-secondary" />
						<SelectFilter
							label="求职状态"
							value={search.intent ?? ""}
							options={INTENT_FILTER_OPTIONS}
							change={(v) => updateSearch({ intent: v || undefined })}
						/>
						<SelectFilter
							label="跟进日期"
							value={search.follow ?? ""}
							options={FOLLOW_FILTER_OPTIONS}
							change={(v) => updateSearch({ follow: v || undefined })}
						/>
					</>
				)}
				<div className="ms-auto flex items-center gap-1.5">
					<SearchBar
						aria-label="搜索清单成员"
						expandable
						placeholder="姓名、公司或备注"
						value={q}
						onChange={setQ}
						onSearch={(v) => updateSearch({ q: v || undefined })}
					/>
					{external && (
						<SelectFilter
							label="排序"
							value={search.sort ?? "added"}
							options={LIST_SORT_OPTIONS}
							change={(v) =>
								updateSearch({ sort: v === "added" ? undefined : v })
							}
						/>
					)}
				</div>
			</div>

			<ListSurface>
				{table.total ? (
					<Table narrow="cards">
						<TableHeader>
							<TableRow>
								<TableHead className="w-[26%]">候选人</TableHead>
								<TableHead>状态</TableHead>
								{external && <TableHead>跟进进度</TableHead>}
								<TableHead className="w-[30%]">个人备注</TableHead>
								<TableHead>加入日期</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{table.rows.map((p) => {
								const isExternal = p.talentType === "外部候选人";
								const role = dots(p.dept || p.recentCompany, p.title);
								return (
									<TableRow
										key={p.personId}
										onActivate={() => void router.navigate(link(p.personId))}
									>
										<TableCell
											cellLabel="候选人"
											cellSlot="title"
											className="min-w-44"
										>
											<div className="flex flex-col gap-0.5">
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
												{role && (
													<span className="truncate text-fg-secondary text-xs">
														{role}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell cellLabel="状态" className="whitespace-nowrap">
											{isExternal ? (
												<CandidateIntentTag intent={p.intent || "未触达"} />
											) : (
												<Tag size="small" variant="filled">
													{dots("在职", p.level)}
												</Tag>
											)}
										</TableCell>
										{external && (
											<TableCell
												cellLabel="跟进进度"
												className="whitespace-nowrap"
											>
												{isExternal ? (
													<FollowUpProgress
														lastTouchedAt={p.touched}
														nextFollowUpAt={p.follow}
														today={currentDay}
													/>
												) : (
													<span className="text-fg-tertiary">—</span>
												)}
											</TableCell>
										)}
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
											className="whitespace-nowrap text-fg-tertiary text-xs tabular-nums"
										>
											{p.added}
										</TableCell>
										<TableCell
											cellLabel="操作"
											cellSlot="extra"
											className="whitespace-nowrap text-end"
										>
											<div className="inline-flex flex-nowrap items-center justify-end gap-1">
												{isExternal && operate && (
													<Button
														className="text-fg-secondary hover:text-fg"
														onClick={(e) => {
															e.stopPropagation();
															setContact({
																personId: p.personId,
																name: p.name,
															});
														}}
														size="small"
														type="text"
													>
														登记联系
													</Button>
												)}
												<DropdownMenuRoot>
													<DropdownMenuTrigger>
														<ActionIcon
															aria-label={`更多操作 · ${p.name}`}
															icon={MoreHorizontalIcon}
															onClick={(e) => e.stopPropagation()}
															size="small"
															title="更多操作"
														/>
													</DropdownMenuTrigger>
													<DropdownMenuPortal>
														<DropdownMenuPositioner align="end">
															<DropdownMenuPopup>
																{renderDropdownMenuItems([
																	{
																		key: "remove",
																		label: "移出清单",
																		danger: true,
																		onClick: () =>
																			confirmRemove(p.personId, p.name),
																	},
																])}
															</DropdownMenuPopup>
														</DropdownMenuPositioner>
													</DropdownMenuPortal>
												</DropdownMenuRoot>
											</div>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				) : filtered ? (
					<Empty
						action={
							<Button
								onClick={() =>
									void navigate({
										search: {
											sort: search.sort,
										},
									})
								}
							>
								清除筛选
							</Button>
						}
						icon={SearchXIcon}
						size="large"
						title="没有符合条件的清单成员"
					/>
				) : (
					<Empty
						icon={UsersIcon}
						size="large"
						title="清单里还没有成员"
						description="可从搜索结果、外部人才池或人员档案勾选加入此清单。"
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
			<ListEditor
				done={async () => {
					await refresh();
				}}
				list={list}
				onOpenChange={setEditing}
				open={editing}
			/>
			{contact && (
				<Modal
					open
					onCancel={() => setContact(null)}
					title={`登记联系 · ${contact.name}`}
				>
					<ModalBody>
						<NewPersonTouch
							onClose={() => setContact(null)}
							personId={contact.personId}
						/>
					</ModalBody>
				</Modal>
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
			<button
				className="group/note -ms-2 flex h-6 w-full min-w-0 items-center justify-between gap-1.5 rounded-sm border border-transparent px-2 text-start text-xs transition-colors hover:bg-fill-tertiary"
				onClick={(e) => {
					e.stopPropagation();
					setDraft(note);
				}}
				type="button"
			>
				<span
					className={
						note
							? "min-w-0 truncate text-fg"
							: "min-w-0 truncate text-fg-tertiary"
					}
					title={note || undefined}
				>
					{note || "添加备注"}
				</span>
				<Icon
					className="shrink-0 text-fg-tertiary opacity-0 transition-opacity group-hover/note:opacity-100"
					icon={PencilLineIcon}
					size={12}
				/>
			</button>
		);
	return (
		<Input
			aria-label="个人备注"
			autoFocus
			className="-ms-2"
			size="small"
			maxLength={500}
			value={draft}
			readOnly={saving}
			onClick={(e) => e.stopPropagation()}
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
