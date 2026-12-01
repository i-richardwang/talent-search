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
 * 搜索入口和最近搜索在上方。人才池随账号权限显示，数据、标签和管理入口在底部。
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
				<Divider className="my-2" />
				{(recent === null || recent.total > 0) && (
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
				)}
			</ScrollArea>
			<div className="max-h-[45%] overflow-y-auto px-1 pb-2">
				<Divider className="my-2" />
				<nav aria-label="底库目录">
					<p className="px-2 text-xs text-fg-tertiary">底库目录</p>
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
						<p className="px-2 text-xs text-fg-tertiary">系统管理</p>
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
			</div>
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
