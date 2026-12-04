import {
	createRootRoute,
	HeadContent,
	Outlet,
	redirect,
	Scripts,
	useLocation,
} from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { PoolPermissions } from "#/components/pool-permissions";
import { ModalHost } from "#/components/ui/modal";
import { Toaster } from "#/components/ui/toast";
import { loginDestination } from "#/lib/auth";
import { currentUser } from "#/server/auth-functions";
import { recentSearches, understandingOn } from "#/server/functions";
import appCss from "../styles.css?url";
import { AppShell } from "./-components/app-shell";
import { PageNotFound } from "./-components/dead-end";
import { NAV_COOKIE, navPrefsOf } from "./-lib/nav-prefs";
import { RECENT_PAGE_SIZE } from "./-lib/recent";
import { RecentsProvider } from "./-lib/recents";

// 首帧绘制前同步系统深浅色主题，避免暗色模式闪白。
const SYNC_COLOR_MODE = `(()=>{try{const m=matchMedia("(prefers-color-scheme: dark)"),a=e=>{const d=document.documentElement;d.classList.toggle("dark",e.matches);d.style.colorScheme=e.matches?"dark":"light"};a(m);m.addEventListener("change",a)}catch(e){}})()`;

const readNavPrefs = createIsomorphicFn()
	.server(() => navPrefsOf(getCookie(NAV_COOKIE)))
	.client(() => {
		const entry = document.cookie
			.split("; ")
			.find((part) => part.startsWith(`${NAV_COOKIE}=`));
		return navPrefsOf(
			entry && decodeURIComponent(entry.slice(NAV_COOKIE.length + 1)),
		);
	});

export const Route = createRootRoute({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ title: "人才搜索" },
		],
		links: [{ rel: "stylesheet", href: appCss }],
	}),
	beforeLoad: async ({ location }) => {
		const user = await currentUser();
		if (!user && location.pathname !== "/login") {
			throw redirect({
				to: "/login",
				search: { redirect: loginDestination(location.href) },
			});
		}
		return { user };
	},
	// recent 为 null 表示加载失败（与空记录区分），由导航栏和首页各自提供重试。
	loader: async ({ context }) => {
		const base = { nav: readNavPrefs(), user: context.user };
		if (!context.user) return { ...base, recent: null, understanding: false };
		const [recent, understanding] = await Promise.all([
			recentSearches({ data: { size: RECENT_PAGE_SIZE } }).catch(() => null),
			understandingOn(),
		]);
		return { ...base, recent, understanding };
	},
	shellComponent: RootDocument,
	component: RootComponent,
	notFoundComponent: PageNotFound,
});

function RootComponent() {
	const { recent, user } = Route.useLoaderData();
	const login = useLocation({
		select: (location) => location.pathname === "/login",
	});
	if (login) return <Outlet />;
	return (
		<PoolPermissions
			value={{
				operate: user?.poolAccess === "operate",
				assist: user?.touchAssist === true,
				admin: user?.admin === true,
				viewerId: user?.id ?? null,
			}}
		>
			<RecentsProvider initial={recent}>
				<AppShell>
					<Outlet />
				</AppShell>
			</RecentsProvider>
		</PoolPermissions>
	);
}

function RootDocument({ children }: { children: ReactNode }) {
	return (
		// 内联脚本会在水合前修改 <html> 的 class 与 colorScheme，抑制预期的水合差异警告。
		<html lang="zh-CN" suppressHydrationWarning>
			<head>
				<HeadContent />
				{/* biome-ignore lint/security/noDangerouslySetInnerHtml: 常量脚本，无外部输入 */}
				<script dangerouslySetInnerHTML={{ __html: SYNC_COLOR_MODE }} />
			</head>
			<body className="bg-canvas text-fg">
				<MotionConfig reducedMotion="user">
					{children}
					<Toaster />
					<ModalHost />
				</MotionConfig>
				<Scripts />
			</body>
		</html>
	);
}
