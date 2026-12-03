import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
	FolderInputIcon,
	ListPlusIcon,
	SearchXIcon,
	UploadIcon,
	UsersIcon,
} from "lucide-react";
import { useState } from "react";
import { AddToPool } from "#/components/add-to-pool";
import { BulkAssign } from "#/components/person-owner";
import { usePoolPermissions } from "#/components/pool-permissions";
import {
	ActionsCell,
	FollowUpCell,
	IntentCell,
	LastTouchedCell,
	NoteCell,
	OwnerCell,
	PersonCell,
	Roster,
	type RosterPerson,
	SelectCell,
	SelectHead,
	TouchDialog,
	useRowSelection,
} from "#/components/roster-cells";
import {
	FOLLOW_FILTER_OPTIONS,
	FOLLOW_SORT_OPTIONS,
	INTENT_FILTER_OPTIONS,
	OwnerFilter,
} from "#/components/roster-filters";
import { CollectToList } from "#/components/sourcing-list-actions";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { FilterSelect } from "#/components/ui/filter-button";
import { SearchBar } from "#/components/ui/search-bar";
import {
	Table,
	TableBody,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { Toolbar, ToolbarButton } from "#/components/ui/toolbar";
import { roleLine, STATUS_FIELD } from "#/lib/person-status";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import { poolSearch } from "#/routes/-lib/pool-search";
import type { PoolView } from "../-lib/pool-view";
import type { PoolActions, PoolBoardData } from "./pool-board";

type Members = Extract<PoolBoardData["list"], { tab: "members" }>;

/**
 * 池里的人：筛选在名单正上方，表里一行是一个人的意向、下次跟进、最近联系、跟进人和最近一条
 * 联系备注，行尾登记联系。勾选后可以一起加入清单、分配跟进人或加入别的池。
 */
export function PoolMembers({
	board,
	members,
	view,
	actions,
	pending,
	today,
	onUpload,
}: {
	board: PoolBoardData;
	members: Members;
	view: PoolView;
	actions: PoolActions;
	pending: boolean;
	today: string;
	/** 池里还没有人时空态上的上传；不给就是没有维护权限。 */
	onUpload?: () => void;
}) {
	const { operate } = usePoolPermissions();
	const router = useRouter();
	const navigate = useNavigate({ from: "/pools" });
	const { rows, page } = members.table;
	const [needle, setNeedle] = useSearchDraft(view.q, view.pool?.id ?? "");
	const [contact, setContact] = useState<RosterPerson | null>(null);
	const selection = useRowSelection(
		JSON.stringify(view),
		rows.map((m) => m.personId),
	);
	const picked = rows.filter((m) => selection.picked.includes(m.personId));
	const external = picked
		.filter((m) => m.talentType === "外部候选人")
		.map((m) => m.personId);
	const filtered = Boolean(view.q || view.owner || view.intent || view.follow);

	// 名单上的链接回到的是当前载入的这一页：池、筛选和排序都照旧
	const searchAt = (at: number, q = board.q) =>
		poolSearch({
			follow: view.follow,
			intent: view.intent,
			owner: view.owner,
			page: at,
			poolId: board.selected ?? undefined,
			q,
			sort: view.sort,
		});
	const filter = (next: Record<string, unknown>) =>
		void navigate({ search: { ...searchAt(1), ...next } });

	const filters = (
		<div className="flex flex-wrap items-center gap-2">
			<OwnerFilter
				onChange={(owner) => filter({ owner })}
				owners={board.owners}
				value={view.owner}
			/>
			<FilterSelect
				label={STATUS_FIELD.intent}
				onChange={(intent) => filter({ intent: intent || undefined })}
				options={INTENT_FILTER_OPTIONS}
				value={view.intent ?? ""}
			/>
			<FilterSelect
				label={STATUS_FIELD.nextFollowUp}
				onChange={(follow) => filter({ follow: follow || undefined })}
				options={FOLLOW_FILTER_OPTIONS}
				value={view.follow ?? ""}
			/>
			<div className="ms-auto flex items-center gap-1.5">
				<SearchBar
					aria-label="找姓名、公司、部门、岗位或联系备注"
					expandable
					loading={pending}
					onChange={setNeedle}
					onSearch={(q) => void navigate({ search: searchAt(1, q) })}
					placeholder="姓名、公司、部门、岗位或备注"
					value={needle}
				/>
				<FilterSelect
					label="排序"
					onChange={(sort) => filter({ sort })}
					options={FOLLOW_SORT_OPTIONS}
					value={view.sort ?? "follow"}
				/>
			</div>
		</div>
	);

	if (!rows.length)
		return (
			<>
				{/* 池里没人、也没有筛选时没什么可筛的，不画筛选条 */}
				{filtered && filters}
				<ListSurface busy={pending}>
					{filtered ? (
						<Empty
							action={
								<Button
									disabled={pending}
									render={
										<Link
											search={poolSearch({
												poolId: board.selected ?? undefined,
											})}
											to="/pools"
										/>
									}
								>
									{view.q ? "清除搜索" : "清除筛选"}
								</Button>
							}
							description="换个词，或者放宽筛选再看看。"
							icon={SearchXIcon}
							size="large"
							title="没有符合的候选人"
						/>
					) : (
						<Empty
							action={
								onUpload && (
									<Button
										disabled={pending}
										icon={UploadIcon}
										onClick={onUpload}
										type="primary"
									>
										上传简历
									</Button>
								)
							}
							description={
								onUpload
									? "把 PDF 简历拖进这一页，或点「上传简历」。读好后入池，拿不准是谁的会请你确认。"
									: "有维护权限的同事上传简历后，候选人会出现在这里。"
							}
							icon={UsersIcon}
							size="large"
							title="池里还没有候选人"
						/>
					)}
				</ListSurface>
			</>
		);

	return (
		<Roster
			refresh={actions.refresh}
			saveTouch={actions.recordTouch}
			today={today}
		>
			{filters}
			<ListSurface busy={pending}>
				<Table
					aria-label="池里的候选人"
					footer={
						members.table.pages > 1 && (
							<TablePager
								linkTo={(at, state) => (
									<TablePageLink {...state} search={searchAt(at)} to="/pools" />
								)}
								pending={pending}
								table={members.table}
								units={{ row: "位", total: "人" }}
							/>
						)
					}
					inert={pending}
					narrow="stack"
				>
					<TableHeader>
						<TableRow>
							<SelectHead
								ids={rows.map((m) => m.personId)}
								onChange={selection.select}
								picked={selection.picked}
							/>
							<TableHead>候选人</TableHead>
							<TableHead>{STATUS_FIELD.intent}</TableHead>
							<TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>
							<TableHead>{STATUS_FIELD.lastTouched}</TableHead>
							<TableHead>{STATUS_FIELD.owner}</TableHead>
							<TableHead>{STATUS_FIELD.touchNote}</TableHead>
							{operate && <TableHead />}
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((m) => {
							const detail = {
								params: { personId: m.personId },
								resetScroll: false,
								search: searchAt(page),
								to: "/pools/$personId",
							} as const;
							const checked = selection.picked.includes(m.personId);
							return (
								<TableRow
									data-state={checked ? "selected" : undefined}
									key={m.personId}
									onActivate={() => void router.navigate(detail)}
								>
									<SelectCell
										checked={checked}
										name={m.name}
										onChange={(next) => selection.toggle(m.personId, next)}
									/>
									<PersonCell
										link={<Link {...detail} preload={false} />}
										name={m.name}
										role={roleLine(m)}
									/>
									<IntentCell person={m} />
									<FollowUpCell person={m} />
									<LastTouchedCell date={m.lastTouchedAt} />
									<OwnerCell person={m} />
									<NoteCell
										label={STATUS_FIELD.touchNote}
										note={m.latestNotes}
									/>
									{operate && (
										<ActionsCell contact={() => setContact(m)} person={m} />
									)}
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</ListSurface>

			{!pending && picked.length > 0 && (
				<Toolbar
					aria-label="勾选的候选人"
					count={picked.length}
					onClear={() => selection.select([])}
				>
					<CollectToList
						people={selection.picked}
						trigger={(open, opening) => (
							<ToolbarButton
								onClick={open}
								render={
									<Button
										icon={ListPlusIcon}
										loading={opening}
										size="small"
										type="text"
									/>
								}
							>
								加入清单
							</ToolbarButton>
						)}
					/>
					{operate && (
						<BulkAssign
							assign={actions.assignOwners}
							loadAssignees={() => actions.loadAssignees(board.selected)}
							onAssigned={() => selection.select([])}
							people={picked}
						/>
					)}
					{operate && (
						<AddToPool
							internal={picked.length - external.length}
							memberships={view.pool ? [view.pool.name] : []}
							people={external}
							trigger={(open, opening) => (
								<ToolbarButton
									onClick={open}
									render={
										<Button
											disabled={!external.length}
											icon={FolderInputIcon}
											loading={opening}
											size="small"
											type="text"
										/>
									}
								>
									加入人才池
								</ToolbarButton>
							)}
						/>
					)}
				</Toolbar>
			)}

			{contact && (
				<TouchDialog
					draft={actions.draftTouch}
					onClose={() => setContact(null)}
					person={contact}
				/>
			)}
		</Roster>
	);
}
