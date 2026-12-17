import { Link } from "@tanstack/react-router";
import {
	CalendarClockIcon,
	ChevronRightIcon,
	FileTextIcon,
	type LucideIcon,
	SparklesIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type { SearchMode } from "#/capabilities/search/turn-store";
import type { homeLists } from "#/capabilities/sourcing/lists";
import { SourcingListCard } from "#/components/sourcing-list-card";
import { AppHome } from "#/components/ui/app-layout";
import { Block, BlockLink } from "#/components/ui/block";
import {
	GroupBlock,
	GroupBlockAction,
	GroupBlockItem,
} from "#/components/ui/group-block";
import { Icon } from "#/components/ui/icon";
import { TextLink } from "#/components/ui/text-link";
import { useViewerPermissions } from "#/components/viewer-permissions";
import type { QueryInput } from "#/kernel/search/spec";
import { candidateSearch } from "../-lib/candidate-search";
import {
	ago,
	HOME_RECENT_COUNT,
	historyKey,
	recentLabel,
	recentSummary,
} from "../-lib/recent";
import { useHistory } from "../-lib/recents";
import { ModeSelect } from "./mode-select";
import { useNavControl } from "./nav-control";
import { PageHeader } from "./page-header";
import { HistoryLink, LoadFailed, recentIcon } from "./recent-item";
import { ZeroState } from "./zero-state";

export function HomeScreen({
	understanding,
	asked,
	todos,
	lists = [],
	error,
	onQuery,
}: {
	lists?: Awaited<ReturnType<typeof homeLists>>;
	todos?: { follow: number; imports: number } | null;
	understanding: boolean;
	asked: "keyword" | undefined;
	error: string | null;
	onQuery: (input: QueryInput) => boolean | Promise<boolean>;
}) {
	const { page: recent } = useHistory();
	const { copilot } = useViewerPermissions();
	const nav = useNavControl();
	const hasTodos = Boolean(todos && (todos.follow || todos.imports));
	const dashboard = hasTodos || lists.length > 0;
	const sidebarShowsRecent = Boolean(copilot && nav?.docked && nav?.expanded);
	const mode: SearchMode =
		(copilot || understanding) && asked !== "keyword"
			? "conversation"
			: "keyword";
	return (
		<ZeroState
			error={error}
			key={mode}
			layout={(parts) => (
				<AppHome
					dashboard={dashboard}
					header={<PageHeader title={null} />}
					input={parts.input}
					title={
						copilot && mode === "conversation"
							? "今天想从哪里开始？"
							: "想找什么样的人？"
					}
				>
					{todos && hasTodos && (
						<section
							aria-label="我的待办"
							className="flex flex-wrap items-center gap-2"
						>
							{todos.follow > 0 && (
								<TodoLink
									icon={CalendarClockIcon}
									render={<Link to="/follow-ups" />}
								>
									今天要跟进 {todos.follow} 人
								</TodoLink>
							)}
							{todos.imports > 0 && (
								<TodoLink
									icon={FileTextIcon}
									render={
										<Link
											search={candidateSearch({
												pendingOnly: true,
												tab: "imports",
											})}
											to="/candidates"
										/>
									}
								>
									还有 {todos.imports} 份简历待确认
								</TodoLink>
							)}
						</section>
					)}

					{lists.length > 0 && (
						<GroupBlock
							action={
								<TextLink render={<Link to="/lists" />}>查看全部</TextLink>
							}
							title="进行中的寻访清单"
						>
							<div className="grid grid-cols-1 gap-3 @lg:grid-cols-2">
								{lists.map((list) => (
									<SourcingListCard key={list.id} list={list} />
								))}
							</div>
						</GroupBlock>
					)}

					{recent === null || recent.total > 0
						? !(dashboard && sidebarShowsRecent) && <RecentBlock />
						: parts.starters}
				</AppHome>
			)}
			mode={mode}
			assistant={copilot}
			modeSelect={
				(copilot || understanding) && (
					<ModeSelect mode={mode} assistant={copilot} />
				)
			}
			onQuery={onQuery}
		/>
	);
}

function TodoLink({
	icon,
	render,
	children,
}: {
	icon: LucideIcon;
	render: ReactElement;
	children: ReactNode;
}) {
	return (
		<Block
			align="center"
			clickable
			gap={8}
			horizontal
			paddingBlock={8}
			paddingInline={12}
			variant="outlined"
		>
			<Icon className="text-fg-secondary" icon={icon} />
			<BlockLink className="text-fg text-base tabular-nums" render={render}>
				{children}
			</BlockLink>
			<Icon className="text-fg-tertiary" icon={ChevronRightIcon} />
		</Block>
	);
}

function RecentBlock() {
	const control = useNavControl();
	const { page: recent, reload, copilot } = useHistory();
	const shown = recent?.rows.slice(0, HOME_RECENT_COUNT) ?? [];
	return (
		<GroupBlock
			action={
				recent &&
				recent.total > shown.length && (
					<GroupBlockAction onClick={control?.openAllRecents}>
						查看全部
					</GroupBlockAction>
				)
			}
			title={copilot ? "最近记录" : "最近搜索"}
		>
			{recent === null ? (
				<LoadFailed onRetry={reload} />
			) : (
				shown.map((record) =>
					"id" in record ? (
						<GroupBlockItem
							key={historyKey(record)}
							icon={SparklesIcon}
							title={record.title || "新对话"}
							loading={record.running}
							render={<HistoryLink session={record} />}
							extra={ago({
								ageSeconds: (Date.now() - Date.parse(record.updatedAt)) / 1000,
								at: record.updatedAt,
							})}
						/>
					) : (
						<GroupBlockItem
							description={recentSummary(record)}
							extra={<span title={record.at}>{ago(record)}</span>}
							icon={recentIcon(record)}
							key={historyKey(record)}
							loading={record.status === "working"}
							render={
								<Link params={{ turnId: record.turnId }} to="/s/$turnId" />
							}
							title={recentLabel(record)}
						/>
					),
				)
			)}
		</GroupBlock>
	);
}
