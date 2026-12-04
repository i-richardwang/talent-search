import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
	useRouterState,
} from "@tanstack/react-router";
import { createContext, type ReactNode, use, useState } from "react";
import { PoolPermissions } from "#/components/pool-permissions";
import { type NavPrefs, navPrefsOf } from "#/routes/-lib/nav-prefs";
import { StaticRecents } from "#/routes/-lib/recents";
import type { currentUser } from "#/server/auth-functions";
import type { RecentPage } from "#/server/turn";
import { OUTCOME } from "./samples/people";
import { RECENT, THREAD } from "./samples/thread";

const Content = createContext<ReactNode>(null);

const PATHS = [
	"/",
	"/lists",
	"/lists/$listId",
	"/lists/$listId/$personId",
	"/follow-ups",
	"/follow-ups/$personId",
	"/p/$personId",
	"/pools",
	"/pools/$personId",
	"/data",
	"/data/$personId",
	"/terms",
	"/terms/$word",
	"/tasks",
	"/tasks/$runId",
	"/audit",
	"/audit/$eventId",
	"/accounts",
];

export type RootData = {
	nav: NavPrefs;
	recent: RecentPage | null;
	understanding: boolean;
	user: Awaited<ReturnType<typeof currentUser>>;
};

const ROOT_DATA: RootData = {
	user: {
		id: "sample-admin",
		name: "演示管理员",
		username: "admin",
		admin: true,
		poolAccess: "operate",
		touchAssist: true,
		orgs: ["示例科技"],
	},
	nav: navPrefsOf(undefined),
	recent: { next: null, rows: RECENT, total: RECENT.length },
	understanding: true,
};
const TURN_DATA = { result: OUTCOME, thread: THREAD };

function memoryRouter(url: string, rootData: RootData) {
	const root = createRootRoute({
		component: () => (
			<PoolPermissions
				value={{
					operate: rootData.user?.poolAccess === "operate",
					assist: rootData.user?.touchAssist === true,
					admin: rootData.user?.admin === true,
					viewerId: rootData.user?.id ?? null,
				}}
			>
				<StaticRecents page={rootData.recent}>{use(Content)}</StaticRecents>
			</PoolPermissions>
		),
		loader: () => rootData,
	});
	const turn = createRoute({
		getParentRoute: () => root,
		loader: () => TURN_DATA,
		path: "/s/$turnId",
	});
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: [url] }),
		routeTree: root.addChildren([
			...PATHS.map((path) => createRoute({ getParentRoute: () => root, path })),
			turn.addChildren([
				createRoute({ getParentRoute: () => turn, path: "p/$personId" }),
			]),
		]),
	});
	const loaded = new Map<string, unknown>([
		[root.id, rootData],
		[turn.id, TURN_DATA],
	]);
	// 同步预填匹配与 loader 数据，确保 SSR 与测试首次渲染即可就绪
	router.stores.setMatches(
		router.matchRoutes(router.state.location).map((match) => ({
			...match,
			loaderData: loaded.get(match.routeId),
			status: "success",
		})),
	);
	return router;
}

export function Routed({
	children,
	url = "/",
	root,
}: {
	children: ReactNode;
	url?: string;
	root?: Partial<RootData>;
}) {
	const [router] = useState(() => memoryRouter(url, { ...ROOT_DATA, ...root }));
	return (
		<Content value={children}>
			<RouterProvider router={router} />
		</Content>
	);
}

/** 预览内容挂载在根路由下，无法通过 useParams 读取子路由参数，故直接从路径解析 personId。 */
export function useOpenPersonId() {
	return useRouterState({
		select: (state) => /\/p\/([^/]+)$/.exec(state.location.pathname)?.[1],
	});
}
