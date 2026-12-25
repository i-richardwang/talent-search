import assert from "node:assert/strict";
import { test } from "node:test";
import {
	COPILOT_INTERRUPTED,
	type CopilotStoredMessage,
	type CopilotStreamEvent,
	copilotEventOf,
	cutReply,
	foldCopilotEvents,
	settleReply,
} from "#/kernel/workspace-ops";

test("人员引用按正文的 UTF-16 下标接续，停止、重置、重新定稿时不遗留旧下标", () => {
	const reply = foldCopilotEvents([
		{ type: "text", text: "  🌿" },
		{
			type: "text",
			text: "合成甲",
			refs: [{ start: 0, end: 3, personId: "S-A" }],
		},
		{
			type: "text",
			text: "与合成甲。",
			refs: [{ start: 1, end: 4, personId: "S-B" }],
		},
	]);
	assert.deepEqual(reply.refs, [
		{ start: 4, end: 7, personId: "S-A" },
		{ start: 8, end: 11, personId: "S-B" },
	]);
	const stopped = cutReply(reply, "stopped", "已停止");
	assert.equal(stopped.text, "🌿合成甲与合成甲。\n已停止");
	assert.deepEqual(stopped.refs, [
		{ start: 2, end: 5, personId: "S-A" },
		{ start: 6, end: 9, personId: "S-B" },
	]);
	assert.deepEqual(
		foldCopilotEvents([{ type: "interrupted" }], reply).refs,
		stopped.refs,
	);
	assert.deepEqual(
		foldCopilotEvents([{ type: "text-reset" }], reply),
		foldCopilotEvents([]),
	);
	assert.equal(
		settleReply(reply, { status: "done", text: "结束" }).refs,
		undefined,
	);
});

const EVENTS: CopilotStreamEvent[] = [
	{ type: "text", text: "先查一下。" },
	{
		type: "activity",
		activity: { id: "a", label: "查清单", state: "running" },
	},
	{
		type: "activity",
		activity: { id: "a", label: "查清单", state: "running", detail: "第 1 页" },
	},
	{ type: "activity", activity: { id: "b", label: "搜索", state: "running" } },
	{ type: "activity", activity: { id: "a", label: "查清单", state: "done" } },
	{ type: "text-reset" },
	{ type: "search", search: { turnId: "t-1", title: "", status: "running" } },
	{ type: "text", text: "找到" },
	{ type: "text", text: "两位" },
];

test("逐条折叠与一次折叠结果相同：正文接续或作废，步骤与搜索按编号更新、保持先后", () => {
	const whole = foldCopilotEvents(EVENTS);
	assert.deepEqual(whole, {
		status: "running",
		text: "找到两位",
		activities: [
			{ id: "a", label: "查清单", state: "done", detail: "第 1 页" },
			{ id: "b", label: "搜索", state: "running" },
		],
		searches: [{ turnId: "t-1", title: "", status: "running" }],
		proposal: null,
	});
	let live = foldCopilotEvents([]);
	for (const event of EVENTS) live = foldCopilotEvents([event], live);
	assert.deepEqual(live, whole);
});

test("没人收尾：已有的正文留着并写明中断，没做完的记成没完成；重复折叠不变", () => {
	const once = foldCopilotEvents([...EVENTS, { type: "interrupted" }]);
	assert.equal(once.status, "failed");
	assert.equal(once.text, `找到两位\n${COPILOT_INTERRUPTED}`);
	assert.deepEqual(
		once.activities.map((a) => a.state),
		["done", "failed"],
	);
	assert.equal(once.searches[0]?.status, "failed");
	assert.deepEqual(foldCopilotEvents([{ type: "interrupted" }], once), once);
	assert.equal(
		foldCopilotEvents([{ type: "interrupted" }]).text,
		COPILOT_INTERRUPTED,
	);
});

test("定稿事件以落库的消息为准", () => {
	const final = settleReply(foldCopilotEvents(EVENTS), {
		status: "stopped",
		text: "找到两位\n已停止",
	});
	const message: CopilotStoredMessage = {
		...final,
		id: 7,
		sessionId: "s",
		role: "assistant",
		createdAt: "2026-12-01T00:00:00Z",
	};
	assert.deepEqual(
		foldCopilotEvents([...EVENTS, { type: "settled", message }]),
		final,
	);
});

test("租约过期补记的结束事件没有内容，按中断算；别的无关事件不当作助手的事件", () => {
	assert.deepEqual(
		copilotEventOf({
			seq: 3,
			type: "failed",
			payload: { error: "interrupted" },
		}),
		{ type: "interrupted" },
	);
	assert.equal(copilotEventOf({ seq: 1, type: "log", payload: "开始" }), null);
	assert.deepEqual(
		copilotEventOf({ seq: 1, type: "text", payload: EVENTS[0] }),
		EVENTS[0],
	);
});
