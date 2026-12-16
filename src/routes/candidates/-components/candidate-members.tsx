import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { ListPlusIcon, SearchXIcon, UploadIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { BulkAssign } from "#/components/person-owner";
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
import { useViewerPermissions } from "#/components/viewer-permissions";
import {
	usePublishSelection,
	usePublishWorkspaceContext,
} from "#/components/workspace-context";
import { roleLine, STATUS_FIELD } from "#/kernel/person-status";
import { ListSurface, useSearchDraft } from "#/routes/-components/admin-page";
import { TablePageLink, TablePager } from "#/routes/-components/table-pager";
import {
	type CandidateSearch,
	candidateSearch,
} from "#/routes/-lib/candidate-search";
import type { CandidateActions, CandidateBoardData } from "./candidate-board";

type Members = Extract<CandidateBoardData["list"], { tab: "members" }>;

export function CandidateMembers({
	board,
	members,
	search,
	actions,
	pending,
	today,
	onUpload,
}: {
	board: CandidateBoardData;
	members: Members;
	search: CandidateSearch;
	actions: CandidateActions;
	pending: boolean;
	today: string;
	onUpload?: () => void;
}) {
	const { abilities } = useViewerPermissions();
	const canAddToList = abilities["list:write"];
	const canOperatePool = abilities["pool:operate"];
	const selectable = canAddToList || canOperatePool;
	const router = useRouter();
	const navigate = useNavigate({ from: "/candidates" });
	const { rows, page } = members.table;
	const [needle, setNeedle] = useSearchDraft(board.q, "members");
	const [contact, setContact] = useState<RosterPerson | null>(null);
	const selection = useRowSelection(
		JSON.stringify(search),
		rows.map((m) => m.personId),
	);
	const picked = selectable
		? rows.filter((m) => selection.picked.includes(m.personId))
		: [];
	usePublishWorkspaceContext({ page: "candidates" });
	usePublishSelection(picked);
	const filtered = Boolean(
		board.q || search.owner || search.intent || search.follow,
	);

	const searchAt = (at: number, q = board.q) =>
		candidateSearch({
			follow: search.follow,
			intent: search.intent,
			owner: search.owner,
			page: at,
			q,
			sort: search.sort,
		});
	const filter = (next: Record<string, unknown>) =>
		void navigate({ search: { ...searchAt(1), ...next } });

	const filters = (
		<div className="flex flex-wrap items-center gap-2">
			<OwnerFilter
				onChange={(owner) => filter({ owner })}
				owners={board.owners}
				value={search.owner}
			/>
			<FilterSelect
				label={STATUS_FIELD.intent}
				onChange={(intent) => filter({ intent: intent || undefined })}
				options={INTENT_FILTER_OPTIONS}
				value={search.intent ?? ""}
			/>
			<FilterSelect
				label={STATUS_FIELD.nextFollowUp}
				onChange={(follow) => filter({ follow: follow || undefined })}
				options={FOLLOW_FILTER_OPTIONS}
				value={search.follow ?? ""}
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
					value={search.sort ?? "follow"}
				/>
			</div>
		</div>
	);

	if (!rows.length)
		return (
			<>
				{filtered && filters}
				<ListSurface busy={pending}>
					{filtered ? (
						<Empty
							action={
								<Button
									disabled={pending}
									render={
										<Link search={candidateSearch({})} to="/candidates" />
									}
								>
									{board.q ? "清除搜索" : "清除筛选"}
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
									? "把 PDF 简历拖进这一页，或点「上传简历」。读好后自动入库，拿不准是谁的会请你确认。"
									: "有维护权限的同事上传简历后，候选人会出现在这里。"
							}
							icon={UsersIcon}
							size="large"
							title="外部人才库里还没有候选人"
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
					aria-label="外部候选人"
					footer={
						members.table.pages > 1 && (
							<TablePager
								linkTo={(at, state) => (
									<TablePageLink
										{...state}
										search={searchAt(at)}
										to="/candidates"
									/>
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
							{selectable && (
								<SelectHead
									ids={rows.map((m) => m.personId)}
									onChange={selection.select}
									picked={selection.picked}
								/>
							)}
							<TableHead>候选人</TableHead>
							<TableHead>{STATUS_FIELD.intent}</TableHead>
							<TableHead>{STATUS_FIELD.nextFollowUp}</TableHead>
							<TableHead>{STATUS_FIELD.lastTouched}</TableHead>
							<TableHead>{STATUS_FIELD.owner}</TableHead>
							<TableHead>{STATUS_FIELD.touchNote}</TableHead>
							{canOperatePool && <TableHead />}
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((m) => {
							const detail = {
								params: { personId: m.personId },
								resetScroll: false,
								search: searchAt(page),
								to: "/candidates/$personId",
							} as const;
							const checked =
								selectable && selection.picked.includes(m.personId);
							return (
								<TableRow
									data-state={checked ? "selected" : undefined}
									key={m.personId}
									onActivate={() => void router.navigate(detail)}
								>
									{selectable && (
										<SelectCell
											checked={checked}
											name={m.name}
											onChange={(next) => selection.toggle(m.personId, next)}
										/>
									)}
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
									{canOperatePool && (
										<ActionsCell contact={() => setContact(m)} person={m} />
									)}
								</TableRow>
							);
						})}
					</TableBody>
				</Table>
			</ListSurface>

			{selectable && !pending && picked.length > 0 && (
				<Toolbar
					aria-label="勾选的候选人"
					count={picked.length}
					onClear={() => selection.select([])}
				>
					{canAddToList && (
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
					)}
					{canOperatePool && (
						<BulkAssign
							assign={actions.assignOwners}
							loadAssignees={actions.loadAssignees}
							onAssigned={() => selection.select([])}
							people={picked}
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
