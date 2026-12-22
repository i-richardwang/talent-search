import "./dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

const { act, useEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} = await import("@tanstack/react-router");
const { DetailDrawer } = await import("#/components/detail-drawer");
const { AppContent, useWorkspaceSplit, WORKSPACE_SPLIT_MIN, WorkspaceSplit } =
	await import("#/components/ui/app-layout");
const { matchesHotkey } = await import("#/components/ui/hotkey");
const { permissionsFor, ViewerPermissions } = await import(
	"#/components/viewer-permissions"
);
const { AppShell } = await import("#/routes/-components/app-shell");
const { listSearchParams, useListTarget } = await import(
	"#/routes/-components/admin-page"
);
const { MasterDetail } = await import("#/routes/-components/master-detail");
const { getRouter } = await import("#/router");
const { StaticHistory } = await import("#/routes/-lib/history");
const { refreshSection } = await import("#/routes/-lib/refresh");
const { ROOT_DATA, TURN_DATA } = await import(
	"../scripts/design-system/preview/routed"
);
const { PersonPane } = await import(
	"../scripts/design-system/preview/pages/layouts/detail"
);

let root: Root | null = null;
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

async function mount(node: ReactNode) {
	const host = document.createElement("div");
	document.body.append(host);
	const mounted = createRoot(host);
	root = mounted;
	await act(async () => mounted.render(node));
	return host;
}

describe("列表与详情的分栏", () => {
	test("并排的宽度在样式和代码里是同一个数", () => {
		const css = readFileSync(
			resolve(import.meta.dirname, "../src/components/ui/app-layout.css"),
			"utf8",
		);
		const widths = [
			...css.matchAll(/@container workspace \(width [<>]=? (\d+)px\)/g),
		].map(([, px]) => Number(px));
		assert.ok(widths.length > 0);
		assert.deepEqual([...new Set(widths)], [WORKSPACE_SPLIT_MIN]);
	});

	test("服务端直出同时带列表和详情，返回与关闭都在，由样式留一个", () => {
		const markup = renderToString(
			<AppContent>
				<WorkspaceSplit
					detail={
						<DetailDrawer close={() => {}} title="档案">
							详情正文
						</DetailDrawer>
					}
				>
					列表正文
				</WorkspaceSplit>
			</AppContent>,
		);
		assert.match(markup, /列表正文.*详情正文/);
		assert.match(markup, /aria-label="返回列表"/);
		assert.match(markup, /aria-label="关闭"/);
	});

	test("跨过并排宽度时详情不重新挂载", async () => {
		const Native = globalThis.ResizeObserver;
		let resize = (_width: number) => {};
		Object.assign(globalThis, {
			ResizeObserver: class {
				constructor(notify: (entries: object[]) => void) {
					resize = (width) => notify([{ contentRect: { width } }]);
				}
				observe() {}
				disconnect() {}
			},
		});
		let mounts = 0;
		function Detail() {
			useEffect(() => {
				mounts++;
			}, []);
			return <input aria-label="草稿" />;
		}
		const Width = () => <i>{useWorkspaceSplit() ? "并排" : "占满"}</i>;
		try {
			const host = await mount(
				<AppContent>
					<WorkspaceSplit detail={<Detail />}>
						<Width />
					</WorkspaceSplit>
				</AppContent>,
			);
			const draft = host.querySelector("input");
			assert.ok(draft);
			const seen = [];
			for (const width of [
				1200,
				WORKSPACE_SPLIT_MIN - 1,
				WORKSPACE_SPLIT_MIN,
			]) {
				await act(async () => resize(width));
				seen.push(host.querySelector("i")?.textContent);
			}
			assert.deepEqual(seen, ["并排", "占满", "并排"]);
			assert.equal(host.querySelector("input"), draft);
			assert.equal(mounts, 1);
		} finally {
			Object.assign(globalThis, { ResizeObserver: Native });
		}
	});

	test("Esc 关闭详情；正在打字或有弹层开着时让给它们", async () => {
		let closed = 0;
		await mount(
			<DetailDrawer close={() => closed++} title="档案">
				<input aria-label="备注" />
			</DetailDrawer>,
		);
		const esc = () =>
			act(async () => {
				window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
			});
		const input = document.querySelector("input");
		input?.focus();
		await esc();
		assert.equal(closed, 0);
		input?.blur();
		const dialog = document.createElement("div");
		dialog.setAttribute("role", "dialog");
		document.body.append(dialog);
		await esc();
		assert.equal(closed, 0);
		dialog.remove();
		await esc();
		assert.equal(closed, 1);
	});
});

test("搜索里打开一个人的地址：服务端直出就有名单和这个人的详情", async () => {
	const Search = getRouter().routesById["/s/$turnId"].options.component;
	assert.ok(Search);
	const top = createRootRoute({
		beforeLoad: () => ({ user: ROOT_DATA.user }),
		component: () => (
			<ViewerPermissions value={permissionsFor(ROOT_DATA.user)}>
				<StaticHistory page={ROOT_DATA.recent}>
					<AppShell>
						<Outlet />
					</AppShell>
				</StaticHistory>
			</ViewerPermissions>
		),
		loader: () => ROOT_DATA,
	});
	const turn = createRoute({
		component: Search,
		getParentRoute: () => top,
		loader: () => TURN_DATA,
		path: "/s/$turnId",
	});
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: ["/s/turn-a3/p/T0101"] }),
		routeTree: top.addChildren([
			turn.addChildren([
				createRoute({
					component: () => <PersonPane personId="T0101" />,
					getParentRoute: () => turn,
					path: "p/$personId",
				}),
			]),
		]),
	});
	await router.load();
	const markup = renderToString(<RouterProvider router={router} />);
	assert.match(markup, /aria-label="搜索结果"/);
	const detail = markup.split('aria-label="人员详情"')[1];
	assert.ok(detail, "详情栏要在直出里");
	assert.match(detail, /data-pane="detail"/);
	assert.match(detail, /任职经历/);
	assert.doesNotMatch(markup, /aria-label="对话"/);
});

/** 一张列表加详情的小路由树，记下各自取了几次数；held 时列表的数据一直不回来。 */
async function section(from: string) {
	const loads = { list: 0, detail: 0, root: 0 };
	let held = false;
	const top = createRootRoute({
		loader: () => ++loads.root,
		shouldReload: getRouter().routesById.__root__.options.shouldReload,
	});
	const list = createRoute({
		getParentRoute: () => top,
		path: "/data",
		validateSearch: listSearchParams,
		loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
		loader: () => (held ? new Promise(() => {}) : ++loads.list),
		component: function List() {
			const target = useListTarget("/data");
			return (
				<MasterDetail>
					<p>{target ? `去往 ${target.q}/${target.page ?? 1}` : "没有在换"}</p>
				</MasterDetail>
			);
		},
	});
	const router = createRouter({
		routeTree: top.addChildren([
			list.addChildren([
				createRoute({
					component: () => <b>详情</b>,
					getParentRoute: () => list,
					loader: () => ++loads.detail,
					path: "$personId",
				}),
			]),
		]),
		history: createMemoryHistory({ initialEntries: [from] }),
	});
	await router.load();
	const host = await mount(<RouterProvider router={router} />);
	return {
		host,
		loads,
		router,
		async leaveFor(href: string) {
			held = true;
			await act(async () => {
				void router.navigate({ href });
				await new Promise((done) => setTimeout(done, 5));
			});
			return host.querySelector("p")?.textContent;
		},
	};
}

describe("列表换条件的等待状态", () => {
	test("换搜索词途中给出目标条件，开着详情也一样", async () => {
		for (const [from, to, target] of [
			["/data", "/data?q=推荐&page=2", "去往 推荐/2"],
			["/data/P1", "/data/P1?q=推荐", "去往 推荐/1"],
			["/data/P1", "/data?q=推荐", "去往 推荐/1"],
		] as const) {
			const { leaveFor } = await section(from);
			assert.equal(await leaveFor(to), target, `${from} → ${to}`);
			await act(async () => root?.unmount());
		}
	});

	test("只是打开或换一条详情时，列表不算在等", async () => {
		for (const [from, to] of [
			["/data", "/data/P1"],
			["/data/P1", "/data/P2"],
			["/data/P1", "/data"],
		] as const) {
			const { leaveFor } = await section(from);
			assert.equal(await leaveFor(to), "没有在换", `${from} → ${to}`);
			await act(async () => root?.unmount());
		}
	});
});

test("地址进到详情才分栏；改完列表里的人，列表和开着的详情一起重取", async () => {
	const closed = await section("/data");
	assert.equal(closed.host.querySelector(".ui-app-workspace-detail"), null);
	await act(async () => root?.unmount());

	const { host, loads, router } = await section("/data/P1");
	assert.equal(
		host.querySelector(".ui-app-workspace-detail")?.textContent,
		"详情",
	);
	const before = { ...loads };
	await act(async () => refreshSection(router, "/data"));
	assert.deepEqual(loads, {
		detail: before.detail + 1,
		list: before.list + 1,
		root: before.root,
	});
});

test("快捷键：方向键认键名，问号不看 Shift，组字和带修饰键的不算", () => {
	const press = (key: string, init: KeyboardEventInit = {}) =>
		new KeyboardEvent("keydown", { key, ...init });
	assert.ok(matchesHotkey(press("ArrowDown"), "down"));
	assert.ok(!matchesHotkey(press("ArrowDown", { shiftKey: true }), "down"));
	assert.ok(matchesHotkey(press("?", { shiftKey: true }), "?"));
	assert.ok(matchesHotkey(press("Escape"), "esc"));
	assert.ok(matchesHotkey(press(" "), "space"));
	assert.ok(!matchesHotkey(press("j", { ctrlKey: true }), "j"));
	assert.ok(!matchesHotkey(press("Escape", { isComposing: true }), "esc"));
	assert.ok(!matchesHotkey(press("Process"), "/"));
	assert.ok(
		matchesHotkey(press("【", { code: "BracketLeft", ctrlKey: true }), "mod+["),
	);
});
