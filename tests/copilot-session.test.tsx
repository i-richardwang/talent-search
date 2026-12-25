import "./dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Root } from "react-dom/client";
import type { CopilotSearch, CopilotStreamEvent } from "#/kernel/workspace-ops";

const { MotionGlobalConfig } = await import("motion/react");
MotionGlobalConfig.skipAnimations = true;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useLocation, useNavigate } = await import("@tanstack/react-router");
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
let navigate: ReturnType<typeof useNavigate> | null = null;
let path = "";
let href = "";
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
	navigate = useNavigate();
	({ pathname: path, href } = useLocation());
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

async function ask(text: string, userMessageId?: number) {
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
	await stream.send(1, { type: "session", session: SESSION, userMessageId });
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

test("在首页发话：对话在中间展开；搜出名单后页面换过去，助手回到右侧接着同一条回复", async () => {
	await act(async () =>
		root.render(
			<Routed deployment={deploymentOf(modules)} root={{ user }} url="/">
				<AppShell>
					<PageHeader title="首页" />
					<Probe />
				</AppShell>
			</Routed>,
		),
	);
	await act(async () => {
		workspace?.requestCopilot({
			kind: "ask",
			fresh: true,
			surface: "stage",
			text: "找推荐算法",
		});
		await navigate?.({ to: "/", search: { chat: "new" } });
	});
	const stream = await waitFor(() => streams[0], "没有发出提问");
	assert.equal(workspace?.copilotOpen, false, "首页不打开侧栏");
	await stream.send(1, { type: "session", session: SESSION });
	await waitFor(
		() => (href === `/?chat=${SESSION.id}` ? href : undefined),
		"对话建好后地址没有写上它的编号",
	);
	await stream.send(2, { type: "text", text: "先说半句，" });
	const stage = host.querySelector(
		'.ui-app-workspace-stage > section[aria-label="AI 助手"]',
	);
	assert.match(stage?.textContent ?? "", /找推荐算法.*先说半句，/);
	assert.equal(host.querySelector('aside[aria-label="AI 助手"]'), null);

	await stream.send(3, { type: "search", search: SEARCH });
	await waitFor(
		() => (path === "/s/turn-new" ? path : undefined),
		"搜出名单后页面没有换过去",
	);
	assert.equal(workspace?.copilotOpen, true);
	assert.equal(host.querySelector(".ui-app-workspace-stage > section"), null);
	await stream.send(4, { type: "text", text: "后半句。" });
	assert.match(seen() ?? "", /找推荐算法.*先说半句，后半句。/);
	assert.equal(streams.length, 1, "换位置不重发问题、不重连");
});

test("刷新或从链接进到首页的某段对话：按地址选中它；点「新对话」回到干净的首页", async () => {
	await act(async () =>
		root.render(
			<Routed
				deployment={deploymentOf(modules)}
				root={{ user }}
				url={`/?chat=${SESSION.id}`}
			>
				<AppShell>
					<PageHeader title="首页" />
					<Probe />
				</AppShell>
			</Routed>,
		),
	);
	await waitFor(
		() => (workspace?.activeSessionId === SESSION.id ? true : undefined),
		"没有按地址选中对话",
	);
	const fresh = await waitFor(
		() =>
			host.querySelector<HTMLButtonElement>(
				'.ui-app-workspace-stage button[aria-label="返回首页"]',
			) ?? undefined,
		"舞台上没有返回首页",
	);
	await act(async () => fresh.click());
	await waitFor(() => (href === "/" ? href : undefined), "没有回到首页");
	assert.equal(
		workspace?.activeSessionId,
		null,
		"清掉的对话没有被地址又选回来",
	);
	assert.equal(host.querySelector(".ui-app-workspace-stage > section"), null);
});

test("新发的话可立即展开出处，同一份提议续办只剩最新入口", async () => {
	const text = "合成甲，明天再聊。";
	const first = await ask(text, 101);
	const settled = (id: number, originId?: number): CopilotStreamEvent => ({
		type: "settled",
		message: {
			id,
			sessionId: SESSION.id,
			role: "assistant",
			status: "done",
			text: "请确认",
			activities: [],
			searches: [],
			createdAt: SESSION.createdAt,
			proposal: {
				originId,
				operations: [
					{
						kind: "record_touch",
						personId: "SYNTH-A",
						touch: { touched: null, notes: "明天再聊" },
					},
				],
				previews: [
					{
						kind: "record_touch",
						index: 0,
						target: "合成甲",
						status: "ready",
						diff: [],
					},
				],
				ambiguous: [],
				digest: null,
				sources: { "op-0": { messageId: 101, start: 0, end: 3 } },
			},
		},
	});
	await first.send(2, settled(102));
	await first.drop();
	assert.equal(host.querySelector("blockquote")?.textContent, text);
	await act(async () => {
		workspace?.requestCopilot({ kind: "ask", text: "继续处理剩下的" });
	});
	const next = await waitFor(() => streams[1], "未发出续办");
	await next.send(1, { type: "session", session: SESSION, userMessageId: 103 });
	await next.send(2, settled(104, 102));
	await next.drop();
	assert.equal(host.querySelectorAll('[aria-label="待确认的操作"]').length, 1);
	assert.equal(host.querySelectorAll("blockquote").length, 1);
	assert.equal(host.querySelector("blockquote")?.textContent, text);
	await act(async () => {
		workspace?.requestCopilot({ kind: "ask", text: "剩下的都不用记了" });
	});
	const cancel = await waitFor(() => streams[2], "没有发送撤回请求");
	await cancel.send(1, {
		type: "session",
		session: SESSION,
		userMessageId: 105,
	});
	await cancel.send(2, {
		type: "settled",
		replacedMessageId: 104,
		message: {
			id: 106,
			sessionId: SESSION.id,
			role: "assistant",
			status: "done",
			text: "待办已撤回",
			activities: [],
			searches: [],
			proposal: null,
			createdAt: SESSION.createdAt,
		},
	});
	await cancel.drop();
	assert.equal(host.querySelectorAll('[aria-label="待确认的操作"]').length, 0);
	assert.match(seen() ?? "", /待办已撤回/);
});
