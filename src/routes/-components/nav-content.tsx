import { Link, useLoaderData, useMatchRoute } from "@tanstack/react-router";
import {
	ActivityIcon,
	EllipsisIcon,
	FolderOpenIcon,
	ListIcon,
	ShieldCheckIcon,
	SquarePenIcon,
	TableIcon,
	TagsIcon,
	UserCogIcon,
} from "lucide-react";
import { AppNavHeader } from "#/components/ui/app-layout";
import { Divider } from "#/components/ui/divider";
import { NavGroup, NavGroups, NavItem } from "#/components/ui/nav-item";
import { ScrollArea } from "#/components/ui/scroll-area";
import { NAV_RECENT_COUNT } from "../-lib/recent";
import { useRecents } from "../-lib/recents";
import { AccountMenu } from "./account-menu";
import { ToggleNavButton, useNavControl } from "./nav-control";
import { LoadFailed, RecentItem } from "./recent-item";

/** 导航栏里能收起的组。 */
const GROUPS = ["recent"] as const;

/**
 * 顶区固定账号和核心工作区入口，中区独立滚动最近搜索，底部按底库目录和系统管理分组。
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
			<div className="mt-px flex flex-col px-1">
				<NavItem active={on("/")} icon={SquarePenIcon} render={<Link to="/" />}>
					新搜索
				</NavItem>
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
				className="max-h-[45%] shrink-0"
				contentClassName="flex flex-col px-1 pb-2"
				scrollFade
			>
				<nav aria-label="底库目录">
					<p className="px-2 py-1 font-medium text-fg-tertiary text-xs">
						底库目录
					</p>
					<NavItem
						active={on("/data")}
						icon={TableIcon}
						render={<Link search={{ page: undefined, q: "" }} to="/data" />}
					>
						数据
					</NavItem>
					<NavItem
						active={on("/terms")}
						icon={TagsIcon}
						render={<Link search={{ page: undefined, q: "" }} to="/terms" />}
					>
						标签
					</NavItem>
				</nav>
				{user?.admin && (
					<nav aria-label="系统管理">
						<Divider className="my-2" />
						<p className="px-2 py-1 font-medium text-fg-tertiary text-xs">
							系统管理
						</p>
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
							render={<Link search={{ page: undefined, q: "" }} to="/audit" />}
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
					</nav>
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
