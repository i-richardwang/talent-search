import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Root } from "react-dom/client";
import type { Resume } from "#/kernel/resume";
import type { ProfileRange } from "#/kernel/visibility";

const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;

let reviewResumeImpl: (ask: { data: string }) => Promise<unknown> = async () =>
	null;
let submitDecisionImpl: () => Promise<void> = async () => {};

const { mock } = (await import("bun:test" as string)) as {
	mock: { module(id: string, load: () => unknown): void };
};
mock.module("#/surfaces/rpc/talent-functions", () => ({
	loadCandidateTodos: async () => ({}),
	loadFollowUps: async () => ({}),
	loadCandidateBoard: async () => ({}),
	reviewResume: (ask: { data: string }) => reviewResumeImpl(ask),
	draftTouch: async () => ({
		touched: null,
		intent: null,
		nextFollowUp: null,
		notes: "",
	}),
	recordTouch: async () => ({ status: "applied", message: "ok" }),
	reviseTouch: async () => {},
	deleteSource: async () => {},
	submitDecision: () => submitDecisionImpl(),
	addResume: async () => ({}),
	setPersonOwner: async () => ({}),
	loadOwnerCandidates: async () => [],
	loadAssignees: async () => [],
}));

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
const { permissionsFor, ViewerPermissions } = await import(
	"#/components/viewer-permissions"
);
const { abilitiesOf } = await import("#/kernel/auth");
const { ALL_MODULES, deploymentOf } = await import("#/kernel/modules");
const { Route: ImportRoute } = await import(
	"#/routes/candidates_.imports.$taskId/route"
);
const { SAMPLE_TODAY } = await import(
	"../scripts/design-system/preview/samples/person"
);

let host: HTMLElement;
let root: Root;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	reviewResumeImpl = async () => null;
	submitDecisionImpl = async () => {};
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	document.body.innerHTML = "";
});

const user = {
	id: "viewer",
	name: "演示管理员",
	username: "admin",
	admin: true,
	abilities: abilitiesOf({ role: "admin", poolAccess: "operate" }, ALL_MODULES),
	touchAssist: false,
	copilot: true,
	orgs: ["示例科技"],
};

describe("简历复核提交导航", () => {
	function makeRouter(
		queue: { id: string; filename: string }[],
		taskId: string,
	) {
		reviewResumeImpl = async ({ data: id }) => {
			const draft: Resume = {
				name: "合成候选人",
				school: "",
				education: "",
				contacts: { phone: "", email: "", wechat: "" },
				experiences: [],
			};
			const range: ProfileRange = { visibility: "org", orgPath: "示例科技" };
			return {
				id,
				filename: `${id}.pdf`,
				draft,
				touch: null,
				candidates: [],
				message: "",
				capturedOn: SAMPLE_TODAY,
				range,
				queue,
			};
		};
		const rootRoute = createRootRoute({
			component: () => (
				<ViewerPermissions
					value={permissionsFor({
						id: user.id,
						admin: user.admin,
						touchAssist: user.touchAssist,
						copilot: user.copilot,
						abilities: user.abilities,
					})}
				>
					<Outlet />
				</ViewerPermissions>
			),
		});
		const importRoute = ImportRoute.update({
			id: "/candidates_/imports/$taskId",
			path: "/candidates/imports/$taskId",
			getParentRoute: () => rootRoute,
		} as Parameters<typeof ImportRoute.update>[0]);
		const candidatesRoute = createRoute({
			getParentRoute: () => rootRoute,
			path: "/candidates",
			component: () => <div data-landed="candidates">候选人列表</div>,
		});
		const history = createMemoryHistory({
			initialEntries: [`/candidates/imports/${taskId}`],
		});
		return createRouter({
			routeTree: rootRoute.addChildren([importRoute, candidatesRoute]),
			history,
			context: {
				deployment: deploymentOf(ALL_MODULES),
				user,
			},
		});
	}

	test("提交在途时拦截手工离开，提交成功后绕过拦截自动跳到下一份", async () => {
		let finish!: () => void;
		let started!: () => void;
		const decisionStarted = new Promise<void>((resolve) => {
			started = resolve;
		});
		submitDecisionImpl = () => {
			started();
			return new Promise<void>((resolve) => {
				finish = resolve;
			});
		};
		const router = makeRouter(
			[
				{ id: "t1", filename: "t1.pdf" },
				{ id: "t2", filename: "t2.pdf" },
			],
			"t1",
		);
		await router.load();
		await act(async () => {
			root.render(<RouterProvider router={router} />);
		});

		const submitBtn = [...host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("确认入库"),
		);
		assert.ok(submitBtn);
		await act(async () => {
			submitBtn.click();
		});
		await decisionStarted;
		let manualFinished = false;
		await act(async () => {
			void router
				.navigate({
					search: { page: undefined, q: "", tab: undefined },
					to: "/candidates",
				})
				.finally(() => {
					manualFinished = true;
				});
			await Promise.resolve();
			await Promise.resolve();
		});
		assert.equal(manualFinished, false, "提交在途时手工导航仍受拦截");
		assert.equal(
			router.state.location.pathname,
			"/candidates/imports/t1",
			"提交在途时手工导航仍受拦截",
		);

		await act(async () => {
			finish();
			await Promise.resolve();
			await Promise.resolve();
		});
		await router.load();
		await act(async () => {
			await Promise.resolve();
		});
		assert.equal(router.state.location.pathname, "/candidates/imports/t2");
	});

	test("最后一份提交成功后绕过拦截返回 /candidates", async () => {
		submitDecisionImpl = async () => {};
		const router = makeRouter([{ id: "t1", filename: "t1.pdf" }], "t1");
		await router.load();
		await act(async () => {
			root.render(<RouterProvider router={router} />);
		});
		const submitBtn = [...host.querySelectorAll("button")].find((b) =>
			b.textContent?.startsWith("确认入库"),
		);
		assert.ok(submitBtn);
		await act(async () => {
			submitBtn.click();
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		assert.equal(router.state.location.pathname, "/candidates");
	});
});
