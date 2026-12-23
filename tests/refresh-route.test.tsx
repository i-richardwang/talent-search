import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} = await import("@tanstack/react-router");
const { refreshRoute, refreshSection } = await import("#/routes/-lib/refresh");

let host: HTMLElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = "";
});

/** 真的路由、真的慢 loader：第一次之后每次重取都要等用例放行。 */
async function open() {
	const calls = { list: 0, detail: 0 };
	const gates: PromiseWithResolvers<void>[] = [];
	const slow = async (which: keyof typeof calls) => {
		const n = ++calls[which];
		if (n > 1) {
			const gate = Promise.withResolvers<void>();
			gates.push(gate);
			await gate.promise;
		}
		return n;
	};
	const rootRoute = createRootRoute({ component: Outlet });
	const list = createRoute({
		getParentRoute: () => rootRoute,
		path: "/list",
		loader: () => slow("list"),
		component: () => (
			<>
				<p>名单 {list.useLoaderData()}</p>
				<Outlet />
			</>
		),
	});
	const detail = createRoute({
		getParentRoute: () => list,
		path: "$id",
		shouldReload: ({ cause }) => cause === "enter",
		loader: () => slow("detail"),
		component: () => <p>档案 {detail.useLoaderData()}</p>,
	});
	const router = createRouter({
		history: createMemoryHistory({ initialEntries: ["/list/a"] }),
		routeTree: rootRoute.addChildren([list.addChildren([detail])]),
	});
	await act(async () => {
		root.render(<RouterProvider router={router} />);
		await router.load();
	});
	const seen = () => host.textContent;
	assert.equal(seen(), "名单 1档案 1");
	/** 发起一次重取，记下它完成的那一刻页面与路由数据各是什么。 */
	const refreshing = async (refresh: () => Promise<unknown>) => {
		const done: { page?: string | null; data?: unknown } = {};
		let running: Promise<void> = Promise.resolve();
		await act(async () => {
			running = refresh().then(() => {
				done.page = seen();
				done.data = router.state.matches.find(
					(m) => (m.routeId as string) === "/list",
				)?.loaderData;
			});
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		return { done, running: () => running };
	};
	return { calls, gates, refreshing, router, seen };
}

test("重取一条路由：新数据换上页面之后才算完成，慢的时候不提前返回；开着的下级不跟着重取", async () => {
	const { calls, gates, refreshing, router, seen } = await open();
	const { done, running } = await refreshing(() =>
		refreshRoute(router, "/list"),
	);
	assert.equal(calls.list, 2);
	assert.deepEqual(done, {}, "数据还没回来，不能算完成");
	assert.equal(seen(), "名单 1档案 1", "等的时候旧内容留着");
	await act(async () => {
		gates[0]?.resolve();
		await running();
	});
	assert.deepEqual(done.data, 2);
	assert.equal(seen(), "名单 2档案 1");
	assert.equal(calls.detail, 1);
});

test("连着重取两次：每一次完成时页面都不比它发起时旧", async () => {
	const { gates, refreshing, router, seen } = await open();
	for (const expected of [2, 3]) {
		const { done, running } = await refreshing(() =>
			refreshRoute(router, "/list"),
		);
		assert.deepEqual(done, {});
		await act(async () => {
			gates.at(-1)?.resolve();
			await running();
		});
		assert.deepEqual(done.data, expected);
		assert.equal(seen(), `名单 ${expected}档案 1`);
	}
});

test("重取整个栏目：名单与开着的档案都换成新的才算完成", async () => {
	const { calls, gates, refreshing, router, seen } = await open();
	const { done, running } = await refreshing(() =>
		refreshSection(router, "/list"),
	);
	assert.deepEqual(calls, { list: 2, detail: 2 });
	await act(async () => {
		gates[0]?.resolve();
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	assert.deepEqual(done, {}, "只回来一半不算完成");
	await act(async () => {
		gates[1]?.resolve();
		await running();
	});
	assert.equal(seen(), "名单 2档案 2");
});
