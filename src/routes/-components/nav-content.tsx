import { Link, useLoaderData, useMatchRoute } from "@tanstack/react-router";
import {
	ActivityIcon,
	CalendarClockIcon,
	EllipsisIcon,
	FolderOpenIcon,
	ListIcon,
	SearchIcon,
	ShieldCheckIcon,
	SquarePenIcon,
	TableIcon,
	TagsIcon,
	UserCogIcon,
} from "lucide-react";
import { AppNavHeader } from "#/components/ui/app-layout";
import { Divider } from "#/components/ui/divider";
import { Hotkey } from "#/components/ui/hotkey";
import {
	NavGroup,
	NavGroups,
	NavItem,
	NavSection,
} from "#/components/ui/nav-item";
import { ScrollArea } from "#/components/ui/scroll-area";
import { NAV_RECENT_COUNT } from "../-lib/recent";
import { useRecents } from "../-lib/recents";
import { AccountMenu } from "./account-menu";
import { ToggleNavButton, useNavControl } from "./nav-control";
import { LoadFailed, RecentItem } from "./recent-item";

/** 导航栏里能收起的组。 */
const GROUPS = ["recent"] as const;

/**
 * 顶区固定账号和核心工作区入口，中区独立滚动最近搜索，底部按人才目录和系统管理分组。
 * 还没有搜索记录时最近搜索这一组整个不画：首页那一栏有起步的例子。
 */
export function NavContent() {
	const { user } = useLoaderData({ from: "__root__" });
	const { page: recent } = useRecents();
	const control = useNavControl();
	const matchRoute = useMatchRoute();
	const on = (
		to:
			| "/"
			| "/follow-ups"
			| "/lists"
			| "/pools"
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
				{user && control && (
					<NavItem
						extra={<Hotkey compact keys="mod+k" variant="borderless" />}
						icon={SearchIcon}
						onClick={control.openCommand}
						render={<button type="button" />}
					>
						快速跳转
					</NavItem>
				)}
				<NavItem active={on("/")} icon={SquarePenIcon} render={<Link to="/" />}>
					新搜索
				</NavItem>
				{user?.poolAccess === "operate" && (
					<NavItem
						active={on("/follow-ups")}
						icon={CalendarClockIcon}
						render={<Link to="/follow-ups" />}
					>
						我的跟进
					</NavItem>
				)}
				{user && (
					<NavItem
						active={on("/lists")}
						icon={ListIcon}
						render={<Link to="/lists" />}
					>
						寻访清单
					</NavItem>
				)}
				{user && user.poolAccess !== "none" && (
					<NavItem
						active={on("/pools")}
						icon={FolderOpenIcon}
						render={
							<Link
								search={{
									page: undefined,
									poolId: undefined,
									q: "",
									tab: undefined,
								}}
								to="/pools"
							/>
						}
					>
						外部人才池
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
				{user?.admin && (
					<>
						<Divider className="my-2" />
						<NavSection title="系统管理">
							<NavItem
								active={on("/tasks")}
								icon={ActivityIcon}
								render={<Link to="/tasks" />}
							>
								任务
							</NavItem>
							<NavItem
								active={on("/audit")}
								icon={ShieldCheckIcon}
								render={
									<Link search={{ page: undefined, q: "" }} to="/audit" />
								}
							>
								审计
							</NavItem>
							<NavItem
								active={on("/accounts")}
								icon={UserCogIcon}
								render={
									<Link search={{ page: undefined, q: "" }} to="/accounts" />
								}
							>
								账号
							</NavItem>
						</NavSection>
					</>
				)}
			</ScrollArea>
		</>
	);
}

/** 最近搜索这一组：列不完时最后一行「更多」打开全部记录的抽屉。 */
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
