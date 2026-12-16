import { Link } from "@tanstack/react-router";
import {
	CalendarClockIcon,
	ChevronRightIcon,
	FileTextIcon,
	type LucideIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type { QueryInput } from "#/capabilities/search/spec";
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
import { candidateSearch } from "../-lib/candidate-search";
import {
	ago,
	HOME_RECENT_COUNT,
	recentLabel,
	recentSummary,
} from "../-lib/recent";
import { useRecents } from "../-lib/recents";
import { ModeSelect } from "./mode-select";
import { useNavControl } from "./nav-control";
import { PageHeader } from "./page-header";
import { LoadFailed, recentIcon } from "./recent-item";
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
	const { page: recent } = useRecents();
	const nav = useNavControl();
	const hasTodos = Boolean(todos && (todos.follow || todos.imports));
	const hideRecent = recent && nav?.expanded && (hasTodos || lists.length > 0);
	const mode: SearchMode =
		understanding && asked !== "keyword" ? "conversation" : "keyword";
	return (
		<ZeroState
			error={error}
			key={mode}
			layout={(parts) => (
				<AppHome
					header={<PageHeader title={null} />}
					input={parts.input}
					title="想找什么样的人？"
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
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								{lists.map((list) => (
									<SourcingListCard key={list.id} list={list} />
								))}
							</div>
						</GroupBlock>
					)}

					{recent === null || recent.total > 0 ? (
						<RecentBlock className={hideRecent ? "lg:hidden" : undefined} />
					) : (
						parts.starters
					)}
				</AppHome>
			)}
			mode={mode}
			modeSelect={understanding && <ModeSelect mode={mode} />}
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
			<BlockLink className="text-fg text-sm tabular-nums" render={render}>
				{children}
			</BlockLink>
			<Icon className="text-fg-tertiary" icon={ChevronRightIcon} />
		</Block>
	);
}

function RecentBlock({ className }: { className?: string }) {
	const control = useNavControl();
	const { page: recent, reload } = useRecents();
	const shown = recent?.rows.slice(0, HOME_RECENT_COUNT) ?? [];
	return (
		<GroupBlock
			className={className}
			action={
				recent &&
				recent.total > shown.length && (
					<GroupBlockAction onClick={control?.openAllRecents}>
						查看全部
					</GroupBlockAction>
				)
			}
			title="最近搜索"
		>
			{recent === null ? (
				<LoadFailed onRetry={reload} />
			) : (
				shown.map((record) => (
					<GroupBlockItem
						description={recentSummary(record)}
						extra={<span title={record.at}>{ago(record)}</span>}
						icon={recentIcon(record)}
						key={record.turnId}
						loading={record.status === "working"}
						render={<Link params={{ turnId: record.turnId }} to="/s/$turnId" />}
						title={recentLabel(record)}
					/>
				))
			)}
		</GroupBlock>
	);
}
