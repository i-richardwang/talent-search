import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
	useRouterState,
} from "@tanstack/react-router";
import { createContext, type ReactNode, use, useState } from "react";
import { DeploymentProvider } from "#/components/deployment-context";
import {
	permissionsFor,
	ViewerPermissions,
} from "#/components/viewer-permissions";
import { abilitiesOf } from "#/kernel/auth";
import type { HistoryPage } from "#/kernel/history";
import { ALL_MODULES, type DeploymentConfig } from "#/kernel/modules";
import { StaticHistory } from "#/routes/-lib/history";
import { type NavPrefs, navPrefsOf } from "#/routes/-lib/nav-prefs";
import type { currentUser } from "#/surfaces/rpc/auth-functions";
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
	"/candidates",
	"/candidates/$personId",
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
	recent: HistoryPage | null;
	understanding: boolean;
	assessAvailable: boolean;
	user: Awaited<ReturnType<typeof currentUser>>;
};

export const ROOT_DATA: RootData = {
	user: {
		id: "sample-admin",
		name: "演示管理员",
		username: "admin",
		admin: true,
		abilities: abilitiesOf(
			{ role: "admin", poolAccess: "operate" },
			ALL_MODULES,
		),
		touchAssist: true,
		copilot: false,
		orgs: ["示例科技"],
	},
	nav: navPrefsOf(undefined),
	recent: { next: null, rows: RECENT, total: RECENT.length },
	understanding: true,
	assessAvailable: false,
};
export const TURN_DATA = { result: OUTCOME, thread: THREAD, lists: [] };

function memoryRouter(url: string, rootData: RootData) {
	const context = { user: rootData.user };
	const root = createRootRoute({
		beforeLoad: () => context,
		component: () => (
			<ViewerPermissions value={permissionsFor(rootData.user)}>
				<StaticHistory page={rootData.recent}>{use(Content)}</StaticHistory>
			</ViewerPermissions>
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
			context: { ...match.context, ...context },
			loaderData: loaded.get(match.routeId),
			status: "success",
		})),
	);
	return router;
}

/** deployment 缺省按完整工作台渲染，与 DeploymentProvider 的默认值一致。 */
export function Routed({
	children,
	url = "/",
	root,
	deployment,
}: {
	children: ReactNode;
	url?: string;
	root?: Partial<RootData>;
	deployment?: DeploymentConfig;
}) {
	const [router] = useState(() => memoryRouter(url, { ...ROOT_DATA, ...root }));
	return (
		<Content
			value={
				deployment ? (
					<DeploymentProvider value={deployment}>{children}</DeploymentProvider>
				) : (
					children
				)
			}
		>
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
