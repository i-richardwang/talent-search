import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type { CopilotSearch, CopilotStreamEvent } from "#/kernel/workspace-ops";

const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useLocation } = await import("@tanstack/react-router");
const { useWorkspaceContext } = await import("#/components/workspace-context");
const { abilitiesOf } = await import("#/kernel/auth");
const { deploymentOf, EDITION_MANIFEST } = await import("#/kernel/modules");
const { AppShell } = await import("#/routes/-components/app-shell");
const { PageHeader } = await import("#/routes/-components/page-header");
const { navPrefsOf } = await import("#/routes/-lib/nav-prefs");
const { ROOT_DATA, Routed } = await import(
	"../scripts/design-system/preview/routed"
);

const { modules } = EDITION_MANIFEST.workbench;
const user = {
	...(ROOT_DATA.user ?? assert.fail("示例账号为空")),
	abilities: abilitiesOf({ role: "admin", poolAccess: "operate" }, modules),
	copilot: true,
};
const SESSION = {
	id: "00000000-0000-4000-8000-0000000000aa",
	title: "合成对话",
	searchRootId: null,
	latestTurnId: null,
	running: true,
	createdAt: "2026-12-01T00:00:00Z",
	updatedAt: "2026-12-01T00:00:00Z",
};
const SEARCH: CopilotSearch = {
	turnId: "turn-new",
	title: "推荐算法",
	status: "running",
} as CopilotSearch;

type Stream = {
	url: string;
	method: string;
	send: (seq: number, event: CopilotStreamEvent) => Promise<void>;
	drop: () => Promise<void>;
};
let streams: Stream[] = [];
let workspace: ReturnType<typeof useWorkspaceContext> = null;
let path = "";
let host: HTMLElement;
let root: Root;
const native = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };

beforeEach(() => {
	streams = [];
	sessionStorage.clear();
	Object.assign(globalThis, {
		fetch: async (url: string, init: RequestInit = {}) => {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					init.signal?.addEventListener("abort", () => {
						try {
							controller.close();
						} catch {}
					});
					streams.push({
						drop: () => act(async () => controller.close()),
						method: init.method ?? "GET",
						send: (seq, event) =>
							act(async () => {
								controller.enqueue(
									new TextEncoder().encode(
										`id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`,
									),
								);
								await new Promise((done) => setTimeout(done, 5));
							}),
						url,
					});
				},
			});
			return { ok: true, status: 200, body, text: async () => "" };
		},
		matchMedia: (query: string) =>
			native.matchMedia(query.includes("64rem") ? "(min-width: 1px)" : query),
	});
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	Object.assign(globalThis, native);
	document.body.innerHTML = "";
});

function Probe() {
	workspace = useWorkspaceContext();
	path = useLocation().pathname;
	return null;
}

async function waitFor<T>(
	read: () => T | undefined,
	message: string,
	timeoutMs = 2_000,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = read();
		if (value !== undefined) return value;
		if (Date.now() >= deadline) assert.fail(message);
		await act(async () => {
			await new Promise((done) => setTimeout(done, 10));
		});
	}
}

async function ask(text: string) {
	await act(async () =>
		root.render(
			<Routed
				deployment={deploymentOf(modules)}
				root={{ nav: navPrefsOf("a=1"), user }}
				url="/lists"
			>
				<AppShell>
					<PageHeader title="寻访清单" />
					<Probe />
				</AppShell>
			</Routed>,
		),
	);
	await act(async () => {
		workspace?.requestCopilot({ kind: "ask", text });
	});
	const stream = await waitFor(() => streams[0], "没有发出提问");
	assert.equal(stream.method, "POST");
	await stream.send(1, { type: "session", session: SESSION });
	return stream;
}

const seen = () =>
	host.querySelector('aside[aria-label="AI 助手"]')?.textContent;

test("结束事件就是定稿：不再取一遍对话，也不留在回复中", async () => {
	const stream = await ask("找推荐算法");
	await stream.send(2, { type: "text", text: "正在" });
	await stream.send(3, {
		type: "settled",
		message: {
			id: 9,
			sessionId: SESSION.id,
			role: "assistant",
			status: "done",
			text: "找到两位合成人选",
			activities: [],
			proposal: null,
			searches: [],
			createdAt: "2026-12-01T00:00:05Z",
		},
	});
	await stream.drop();
	assert.match(seen() ?? "", /找推荐算法.*找到两位合成人选/);
	// 测试里没有服务端，真去取对话会落到「没能加载对话」。
	assert.doesNotMatch(seen() ?? "", /没能加载对话/);
	assert.equal(workspace?.activeSessionId, SESSION.id);
	assert.equal(streams.length, 1);
});

test("回复没人收尾就断了：已经说出来的留着，并写明中断了", async () => {
	const stream = await ask("找推荐算法");
	await stream.send(2, {
		type: "activity",
		activity: { id: "a", label: "查看寻访清单", state: "running" },
	});
	await stream.send(3, { type: "text", text: "说到一半" });
	await stream.send(4, { type: "interrupted" });
	await stream.drop();
	assert.match(seen() ?? "", /说到一半\s*连接已重置/);
	assert.doesNotMatch(seen() ?? "", /正在思考/);
	assert.equal(streams.length, 1);
});

test("流中途断开：带着最后的序号续读同一段对话，不重发问题", async () => {
	const stream = await ask("找推荐算法");
	await stream.send(4, { type: "text", text: "前半句，" });
	await stream.drop();
	const again = await waitFor(() => streams[1], "断线后没有续读");
	assert.equal(again.method, "GET");
	assert.equal(again.url, `/api/copilot?sessionId=${SESSION.id}&afterSeq=4`);
	await again.send(5, { type: "text", text: "后半句。" });
	assert.match(seen() ?? "", /前半句，后半句。/);
});

test("助手开着时新搜索带页面过去；收起来以后不把用户带走", async () => {
	const open = await ask("找推荐算法");
	assert.equal(path, "/lists");
	await act(async () => workspace?.setCopilotOpen(false));
	await open.send(2, { type: "search", search: SEARCH });
	assert.equal(path, "/lists", "收起来以后留在原来的页面");

	await act(async () => root.unmount());
	host.innerHTML = "";
	root = createRoot(host);
	streams = [];
	sessionStorage.clear();
	await act(async () => workspace?.selectSession(null));
	const shown = await ask("再找一次");
	await shown.send(2, { type: "search", search: SEARCH });
	assert.equal(path, "/s/turn-new");
});

test("正在看的对话只属于这个标签页", async () => {
	await ask("找推荐算法");
	const saved = (storage: Storage) =>
		Object.keys(storage).filter((key) => storage.getItem(key) === SESSION.id);
	assert.equal(saved(sessionStorage).length, 1);
	assert.deepEqual(saved(localStorage), []);
});
