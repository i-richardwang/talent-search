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
import { DeploymentProvider } from "#/components/deployment-context";
import { ModalHost } from "#/components/ui/modal";
import { Toaster } from "#/components/ui/toast";
import {
	permissionsFor,
	ViewerPermissions,
} from "#/components/viewer-permissions";
import { loginDestination } from "#/kernel/auth";
import { currentUser, loadDeployment } from "#/surfaces/rpc/auth-functions";
import {
	recentSearches,
	searchAvailability,
} from "#/surfaces/rpc/search-functions";
import appCss from "../styles.css?url";
import { AppShell } from "./-components/app-shell";
import { PageNotFound } from "./-components/dead-end";
import { NAV_COOKIE, navPrefsOf } from "./-lib/nav-prefs";
import { pageTitle } from "./-lib/page-title";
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

// 装配随部署固定不变，客户端导航复用首次取到的结果；取失败时下次导航再取。
let clientDeployment: ReturnType<typeof loadDeployment> | undefined;
const fetchDeployment = createIsomorphicFn()
	.server(() => loadDeployment())
	.client(() => {
		clientDeployment ??= loadDeployment().catch((error: unknown) => {
			clientDeployment = undefined;
			throw error;
		});
		return clientDeployment;
	});

export const Route = createRootRoute({
	beforeLoad: async ({ location }) => {
		const [deployment, user] = await Promise.all([
			fetchDeployment(),
			currentUser(),
		]);
		if (!user && location.pathname !== "/login") {
			throw redirect({
				to: "/login",
				search: { redirect: loginDestination(location.href) },
			});
		}
		return { deployment, user };
	},
	// recent 为 null 表示加载失败（与空记录区分），由导航栏和首页各自提供重试。
	loader: async ({ context }) => {
		const base = { nav: readNavPrefs(), user: context.user };
		if (!context.user)
			return {
				...base,
				recent: null,
				understanding: false,
				assessAvailable: false,
			};
		const [recent, availability] = await Promise.all([
			recentSearches({ data: { size: RECENT_PAGE_SIZE } }).catch(() => null),
			searchAvailability(),
		]);
		return { ...base, recent, ...availability };
	},
	// head 读取 beforeLoad 返回的装配，须写在 beforeLoad 与 loader 之后：TS 按属性顺序推断路由类型。
	head: ({ match }) => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			// 根路由 beforeLoad 异常时 head 仍可能执行，此处做空值兜底。
			{ title: pageTitle(match.context.deployment?.instanceName ?? null) },
			// iOS 添加到主屏幕时默认取页面标题，各页标题不同，这里固定为产品名。
			{ name: "apple-mobile-web-app-title", content: "人才搜索" },
		],
		// 图标由 scripts/icons/ 生成在 public/。.ico 标 sizes="32x32"，Chrome 才会选用 SVG 而不是两个都下载。
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", href: "/favicon.ico", sizes: "32x32" },
			{ rel: "icon", href: "/icon.svg", type: "image/svg+xml" },
			{ rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
			{ rel: "manifest", href: "/manifest.webmanifest" },
		],
	}),
	shellComponent: RootDocument,
	component: RootComponent,
	notFoundComponent: PageNotFound,
});

function RootComponent() {
	const { deployment } = Route.useRouteContext();
	const { recent, user } = Route.useLoaderData();
	const login = useLocation({
		select: (location) => location.pathname === "/login",
	});
	return (
		<DeploymentProvider value={deployment}>
			{login ? (
				<Outlet />
			) : (
				<ViewerPermissions value={permissionsFor(user)}>
					<RecentsProvider initial={recent}>
						<AppShell>
							<Outlet />
						</AppShell>
					</RecentsProvider>
				</ViewerPermissions>
			)}
		</DeploymentProvider>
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
