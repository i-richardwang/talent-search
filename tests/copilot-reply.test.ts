import assert from "node:assert/strict";
import { test } from "node:test";
import {
	COPILOT_INTERRUPTED,
	type CopilotStoredMessage,
	type CopilotStreamEvent,
	copilotEventOf,
	foldCopilotEvents,
	settleReply,
} from "#/kernel/workspace-ops";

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
