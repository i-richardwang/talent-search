import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarClockIcon, SearchXIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Roster } from "#/components/roster-cells";
import {
	FOLLOW_FILTER_OPTIONS,
	FOLLOW_SORT_OPTIONS,
	INTENT_FILTER_OPTIONS,
} from "#/components/roster-filters";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { FilterSelect } from "#/components/ui/filter-button";
import { SearchBar } from "#/components/ui/search-bar";
import { Tabs } from "#/components/ui/tabs";
import type { Touch } from "#/ingestion/touch";
import { STATUS_FIELD } from "#/lib/person-status";
import type { TouchTakeover } from "#/lib/talent-pool";
import {
	AdminPage,
	ListSurface,
	useSearchDraft,
} from "#/routes/-components/admin-page";
import { poolSearch } from "#/routes/-lib/pool-search";
import type { followUps } from "#/server/follow-ups";
import { type FollowUpSearch, followUpSearch } from "../-search";
import { FollowUpsTable } from "./follow-ups-table";

export type FollowUpsData = Awaited<ReturnType<typeof followUps>>;

/** 「我的跟进」的写动作，由路由接线；设计系统传样例桩。 */
export type FollowUpActions = {
	draftTouch: (person: string, text: string, today: string) => Promise<Touch>;
	recordTouch: (
		person: string,
		touch: Touch,
		takeover?: TouchTakeover,
	) => Promise<void>;
	refresh: () => Promise<void> | void;
};

/**
 * 本人的跟进队列：「待跟进」是今天到期和逾期的人，「全部」是本人跟进的所有外部候选人。
 * 点开一行在右边看档案。
 */
export function FollowUpsBoard({
	board,
	search,
	actions,
	pending = false,
	today,
	children,
}: {
	board: FollowUpsData;
	search: FollowUpSearch;
	actions: FollowUpActions;
	pending?: boolean;
	today: string;
	children?: ReactNode;
}) {
	const navigate = useNavigate();
	const view = search.view ?? "due";
	const [needle, setNeedle] = useSearchDraft(search.q ?? "", view);
	const filtered = Boolean(search.q || search.intent || search.follow);

	function go(next: FollowUpSearch) {
		void navigate({ search: followUpSearch(next), to: "/follow-ups" });
	}
	function filter(patch: Partial<FollowUpSearch>) {
		go({ ...search, ...patch, page: undefined });
	}

	return (
		<AdminPage fill title="我的跟进">
			<Tabs
				activeKey={view}
				items={[
					{ key: "due", label: "待跟进" },
					{ key: "owned", label: "全部" },
				]}
				onChange={(key) =>
					go({
						intent: search.intent,
						sort: search.sort,
						view: key === "owned" ? "owned" : undefined,
					})
				}
				variant="square"
			/>
			{/* 名单是空的、也没有筛选时没什么可筛的，不画筛选条 */}
			{(board.table.total > 0 || filtered) && (
				<div className="flex flex-wrap items-center gap-2">
					<FilterSelect
						label={STATUS_FIELD.intent}
						onChange={(v) => filter({ intent: v || undefined })}
						options={INTENT_FILTER_OPTIONS}
						value={search.intent ?? ""}
					/>
					{view === "owned" && (
						<FilterSelect
							label={STATUS_FIELD.nextFollowUp}
							onChange={(v) => filter({ follow: v || undefined })}
							options={FOLLOW_FILTER_OPTIONS}
							value={search.follow ?? ""}
						/>
					)}
					<div className="ms-auto flex items-center gap-1.5">
						<SearchBar
							aria-label="找姓名、公司、岗位或联系备注"
							expandable
							loading={pending}
							onChange={setNeedle}
							onSearch={(term) => filter({ q: term || undefined })}
							placeholder="姓名、公司、岗位或备注"
							value={needle}
						/>
						<FilterSelect
							label="排序"
							onChange={(v) => filter({ sort: v === "follow" ? undefined : v })}
							options={FOLLOW_SORT_OPTIONS}
							value={search.sort ?? "follow"}
						/>
					</div>
				</div>
			)}
			<ListSurface busy={pending}>
				{board.table.total > 0 ? (
					<Roster
						refresh={actions.refresh}
						saveTouch={actions.recordTouch}
						today={today}
					>
						<FollowUpsTable
							actions={actions}
							pending={pending}
							search={search}
							table={board.table}
						/>
					</Roster>
				) : filtered ? (
					<Empty
						action={
							<Button
								disabled={pending}
								onClick={() => go({ sort: search.sort, view: search.view })}
							>
								清除筛选
							</Button>
						}
						icon={SearchXIcon}
						size="large"
						title="没有符合筛选的人"
					/>
				) : view === "due" ? (
					<Empty
						action={
							board.owns && (
								<Button
									disabled={pending}
									onClick={() => go({ view: "owned" })}
								>
									看全部
								</Button>
							)
						}
						description="约好的下次跟进到了，人会出现在这里。"
						icon={CalendarClockIcon}
						size="large"
						title="今天没有要跟进的人"
					/>
				) : (
					<Empty
						action={
							<Button render={<Link search={poolSearch({})} to="/pools" />}>
								去人才池
							</Button>
						}
						description="在人才池里认领候选人，或者登记一次联系，人就会出现在这里。"
						icon={UsersIcon}
						size="large"
						title="你还没有在跟进的候选人"
					/>
				)}
			</ListSurface>
			{children}
		</AdminPage>
	);
}
