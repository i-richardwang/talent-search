import { Link, useMatchRoute, useRouteContext } from "@tanstack/react-router";
import {
	ActivityIcon,
	BookUserIcon,
	CalendarClockIcon,
	EllipsisIcon,
	ListIcon,
	SearchIcon,
	ShieldCheckIcon,
	SquarePenIcon,
	TableIcon,
	TagsIcon,
	UserCogIcon,
} from "lucide-react";
import { use } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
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
import { historyKey } from "#/kernel/history";
import { candidateSearch } from "../-lib/candidate-search";
import { useHistory } from "../-lib/history";
import { useHomeChat } from "../-lib/home-chat";
import { NAV_RECENT_COUNT } from "../-lib/recent";
import { AccountMenu } from "./account-menu";
import { InDrawer, ToggleNavButton, useNavControl } from "./nav-control";
import { LoadFailed, RecentItem } from "./recent-item";

const GROUPS = ["recent"] as const;

export function NavContent() {
	const { user } = useRouteContext({ from: "__root__" });

	const workspace = useWorkspaceContext();
	const { page: recent } = useHistory();
	const { copilot } = useViewerPermissions();
	const control = useNavControl();
	const closeDrawer = use(InDrawer);
	const matchRoute = useMatchRoute();
	const homeChat = useHomeChat();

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
			<AppNavHeader
				actions={
					<ActionIcon
						icon={SearchIcon}
						title="快捷跳转与搜索"
						tooltipProps={{ hotkey: "mod+k", placement: "bottom" }}
						size="header"
						onClick={() => {
							closeDrawer?.();
							control?.openCommand();
						}}
					/>
				}
				toggle={<ToggleNavButton />}
			>
				{user && <AccountMenu user={user} />}
			</AppNavHeader>
			<div className="mt-px flex flex-col gap-0.5 px-1">
				<NavItem
					active={on("/") && !homeChat}
					icon={SquarePenIcon}
					render={
						<Link
							// 首页展开着一段对话时这里不算当前页；路由默认只比路径，会把它也标成当前。
							activeOptions={{ exact: true }}
							search={{}}
							to="/"
							onClick={() => {
								if (copilot) workspace?.selectSession(null);
								closeDrawer?.();
							}}
						/>
					}
				>
					{copilot ? "新对话" : "新搜索"}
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
	const { page: recent, reload } = useHistory();
	const { copilot } = useViewerPermissions();

	return (
		<NavGroup title={copilot ? "最近记录" : "最近搜索"} value="recent">
			{recent === null ? (
				<LoadFailed onRetry={reload} />
			) : (
				<>
					{recent.rows.slice(0, NAV_RECENT_COUNT).map((record) => (
						<RecentItem key={historyKey(record)} record={record} />
					))}
					{(recent.total > NAV_RECENT_COUNT || recent.next !== null) && (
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
