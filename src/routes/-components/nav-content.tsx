import { Link, useLoaderData, useMatchRoute } from "@tanstack/react-router";
import {
	ActivityIcon,
	BookUserIcon,
	CalendarClockIcon,
	EllipsisIcon,
	ListIcon,
	ShieldCheckIcon,
	SparklesIcon,
	SquarePenIcon,
	TableIcon,
	TagsIcon,
	UserCogIcon,
} from "lucide-react";
import { use } from "react";
import { AppNavHeader } from "#/components/ui/app-layout";
import { Divider } from "#/components/ui/divider";
import {
	NavGroup,
	NavGroups,
	NavItem,
	NavSection,
} from "#/components/ui/nav-item";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { candidateSearch } from "../-lib/candidate-search";
import { NAV_RECENT_COUNT } from "../-lib/recent";
import { useRecents } from "../-lib/recents";
import { AccountMenu } from "./account-menu";
import { InDrawer, ToggleNavButton, useNavControl } from "./nav-control";
import { LoadFailed, RecentItem } from "./recent-item";

const GROUPS = ["recent"] as const;

export function NavContent() {
	const { user } = useLoaderData({ from: "__root__" });
	const { copilot } = useViewerPermissions();
	const { page: recent } = useRecents();
	const control = useNavControl();
	const closeDrawer = use(InDrawer);
	const matchRoute = useMatchRoute();
	const workspace = useWorkspaceContext();
	const on = (
		to:
			| "/"
			| "/follow-ups"
			| "/lists"
			| "/candidates"
			| "/data"
			| "/terms"
			| "/tasks"
			| "/audit"
			| "/accounts",
	) => Boolean(matchRoute({ to, fuzzy: to !== "/" }));
	const folded = control?.prefs.folded ?? [];
	return (
		<>
			<AppNavHeader toggle={<ToggleNavButton />}>
				{user && <AccountMenu user={user} />}
			</AppNavHeader>
			<div className="mt-px flex flex-col gap-0.5 px-1">
				<NavItem active={on("/")} icon={SquarePenIcon} render={<Link to="/" />}>
					新搜索
				</NavItem>
				{user?.abilities["pool:operate"] && (
					<NavItem
						active={on("/follow-ups")}
						icon={CalendarClockIcon}
						render={<Link to="/follow-ups" />}
					>
						我的跟进
					</NavItem>
				)}
				{user?.abilities["list:read"] && (
					<NavItem
						active={on("/lists")}
						icon={ListIcon}
						render={<Link to="/lists" />}
					>
						寻访清单
					</NavItem>
				)}
				{user?.abilities["pool:read"] && (
					<NavItem
						active={on("/candidates")}
						icon={BookUserIcon}
						render={<Link search={candidateSearch({})} to="/candidates" />}
					>
						外部人才库
					</NavItem>
				)}
				{copilot && workspace && (
					<NavItem
						icon={SparklesIcon}
						onClick={() => {
							closeDrawer?.();
							workspace.setCopilotOpen(true);
						}}
						render={<button type="button" />}
					>
						整理助手
					</NavItem>
				)}
			</div>
			<ScrollArea
				className="min-h-0 flex-1"
				contentClassName="flex min-h-full flex-col gap-px px-1 pb-2"
				scrollFade
			>
				{(recent === null || recent.total > 0) && (
					<>
						<Divider className="my-2" />
						<NavGroups
							onValueChange={(open) =>
								control?.setPrefs({
									folded: GROUPS.filter((key) => !open.includes(key)),
								})
							}
							value={GROUPS.filter((key) => !folded.includes(key))}
						>
							<RecentGroup />
						</NavGroups>
					</>
				)}
			</ScrollArea>
			<div className="px-1">
				<Divider className="my-2" />
			</div>
			<ScrollArea
				className="ui-nav-footer"
				contentClassName="flex flex-col px-1 pb-2"
				scrollFade
			>
				<NavSection title="人才目录">
					<NavItem
						active={on("/data")}
						icon={TableIcon}
						render={<Link search={{ page: undefined, q: "" }} to="/data" />}
					>
						人员总库
					</NavItem>
					<NavItem
						active={on("/terms")}
						icon={TagsIcon}
						render={<Link search={{ page: undefined, q: "" }} to="/terms" />}
					>
						技能词典
					</NavItem>
				</NavSection>
				{(user?.abilities["task:manage"] ||
					user?.abilities["audit:read"] ||
					user?.abilities["account:manage"]) && (
					<>
						<Divider className="my-2" />
						<NavSection title="系统管理">
							{user.abilities["task:manage"] && (
								<NavItem
									active={on("/tasks")}
									icon={ActivityIcon}
									render={<Link to="/tasks" />}
								>
									任务
								</NavItem>
							)}
							{user.abilities["audit:read"] && (
								<NavItem
									active={on("/audit")}
									icon={ShieldCheckIcon}
									render={
										<Link search={{ page: undefined, q: "" }} to="/audit" />
									}
								>
									审计
								</NavItem>
							)}
							{user.abilities["account:manage"] && (
								<NavItem
									active={on("/accounts")}
									icon={UserCogIcon}
									render={
										<Link search={{ page: undefined, q: "" }} to="/accounts" />
									}
								>
									账号
								</NavItem>
							)}
						</NavSection>
					</>
				)}
			</ScrollArea>
		</>
	);
}

function RecentGroup() {
	const control = useNavControl();
	const { page: recent, reload } = useRecents();

	return (
		<NavGroup title="最近搜索" value="recent">
			{recent === null ? (
				<LoadFailed onRetry={reload} />
			) : (
				<>
					{recent.rows.slice(0, NAV_RECENT_COUNT).map((record) => (
						<RecentItem key={record.turnId} record={record} />
					))}
					{recent.total > NAV_RECENT_COUNT && (
						<NavItem
							icon={EllipsisIcon}
							onClick={control?.openAllRecents}
							render={<button type="button" />}
						>
							更多
						</NavItem>
					)}
				</>
			)}
		</NavGroup>
	);
}
