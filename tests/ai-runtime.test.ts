import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { tool } from "ai";
import { z } from "zod";

process.env.LLM_BASE_URL = "http://llm.invalid/v1";
process.env.LLM_MODEL = "fake";
for (const key of ["TOUCH_BASE_URL", "TOUCH_MODEL", "COPILOT_BASE_URL"])
	delete process.env[key];

const { leadingObject } = await import("#/platform/ai/repair");
const { Rejected, runAgent, runStructured } = await import(
	"#/platform/ai/runtime"
);
const { assessPersonCondition } = await import("#/agents/search/assess");

type Request = {
	messages: { role: string; content: unknown }[];
	tool_choice?: unknown;
};
type Reply =
	| { text: string }
	| { calls: [name: string, args: string][] }
	| { status: number };

const original = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = original;
});

/** 按顺序回放模型应答，记录每次请求体。 */
function replaying(replies: Reply[]) {
	const requests: Request[] = [];
	globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
		requests.push(JSON.parse(String(init?.body)));
		const reply = replies[Math.min(requests.length, replies.length) - 1];
		if (!reply || "status" in reply)
			return new Response("{}", { status: reply?.status ?? 500 });
		const message =
			"text" in reply
				? { role: "assistant", content: reply.text }
				: {
						role: "assistant",
						content: null,
						tool_calls: reply.calls.map(([name, args], i) => ({
							id: `call-${requests.length}-${i}`,
							type: "function",
							function: { name, arguments: args },
						})),
					};
		return Response.json({
			id: "c",
			created: 0,
			model: "fake",
			choices: [
				{
					index: 0,
					message,
					finish_reason: "text" in reply ? "stop" : "tool_calls",
				},
			],
		});
	}) as typeof fetch;
	return requests;
}

test("截取首个完整对象，只容忍末尾多余的闭合括号", () => {
	assert.equal(leadingObject('{"a":[1,{"b":"}"}]}}}'), '{"a":[1,{"b":"}"}]}');
	assert.equal(leadingObject(' {"a":1} ] }'), '{"a":1}');
	assert.equal(leadingObject('{"a":1} 多余'), null);
	assert.equal(leadingObject("[1]"), null);
	assert.equal(leadingObject('{"a":"\\"}"'), null);
});

test("结构化抽取自动修复末尾多余括号：读经历的结论照收", async () => {
	const requests = replaying([
		{ calls: [["assess", '{"items":[{"n":1,"verdict":"unfit"}]}}}']] },
	]);
	const results = await assessPersonCondition({
		version: "synthetic",
		label: "巡检",
		criterion: "设备巡检",
		segments: [{ content: "runtime-repair", text: "岗位：销售" }],
	});
	assert.equal(results[0]?.verdict, "unfit");
	assert.equal(requests.length, 1);
});

test("多步工具循环同样修复参数，并按顺序报出步骤、工具起止与结束", async () => {
	const requests = replaying([
		{ calls: [["note", '{"word":"巡检"}}']] },
		{ text: "记好了" },
	]);
	const seen: unknown[] = [];
	const events: string[] = [];
	const outcome = await runAgent({
		profile: "understanding",
		zone: "blind",
		instructions: "记下关键词",
		prompt: "巡检",
		tools: {
			note: tool({
				inputSchema: z.object({ word: z.string() }),
				execute: async (input) => {
					seen.push(input);
					return { ok: true };
				},
			}),
		},
		maxSteps: 3,
		onEvent: (event) => {
			events.push(
				event.type === "tool_start" ? `tool_start:${event.tool}` : event.type,
			);
		},
	});
	assert.deepEqual(seen, [{ word: "巡检" }]);
	assert.equal(outcome.text, "记好了");
	assert.equal(outcome.violated, false);
	assert.equal(requests.length, 2);
	assert.deepEqual(events, [
		"step_start",
		"tool_start:note",
		"tool_end",
		"step_start",
		"done",
	]);
});

test("要求调用工具却只回正文时不抛错，交给调用方按终态判断", async () => {
	replaying([{ text: "我想先聊聊" }]);
	const outcome = await runAgent({
		profile: "understanding",
		zone: "blind",
		instructions: "必须调用工具",
		prompt: "随便说点",
		tools: {
			submit: tool({ inputSchema: z.object({}), execute: async () => "" }),
		},
		toolChoice: "required",
		maxSteps: 2,
	});
	assert.equal(outcome.violated, true);
	assert.match(outcome.text, /先聊聊/);
});

test("端点拒绝或已中止时报出对应故障再抛出", async () => {
	replaying([{ status: 401 }]);
	const faults: string[] = [];
	const onEvent = (event: { type: string; fault?: string }) => {
		if (event.type === "error" && event.fault) faults.push(event.fault);
	};
	const base = {
		profile: "understanding" as const,
		zone: "blind" as const,
		instructions: "x",
		prompt: "x",
		tools: {},
		maxSteps: 1,
		onEvent,
	};
	await assert.rejects(runAgent(base));
	const stop = new AbortController();
	stop.abort();
	await assert.rejects(runAgent({ ...base, abortSignal: stop.signal }));
	assert.deepEqual(faults, ["rejected", "aborted"]);
});

test("确定性校验不过时把拒收理由交还模型修正，第二份合格即收下", async () => {
	const requests = replaying([
		{ calls: [["draft", '{"n":0}']] },
		{ calls: [["draft", '{"n":3}']] },
	]);
	const value = await runStructured({
		profile: "touch",
		zone: "workspace",
		instructions: "给一个正数",
		prompt: "给个数",
		tool: {
			name: "draft",
			description: "提交",
			input: z.object({ n: z.int() }),
		},
		accept: ({ n }) => (n > 0 ? n : new Rejected("要正数")),
		attempts: 2,
		selfCorrect: true,
		failure: "没给正数",
	});
	assert.equal(value, 3);
	assert.equal(requests.length, 2);
	const feedback = requests[1]?.messages.find((m) => m.role === "tool");
	assert.match(JSON.stringify(feedback?.content), /要正数/);
	assert.deepEqual(requests[0]?.tool_choice, {
		type: "function",
		function: { name: "draft" },
	});
});

test("信任区不符的调用一次请求都不发", async () => {
	const requests = replaying([{ text: "不该到这里" }]);
	await assert.rejects(
		runStructured({
			profile: "touch",
			zone: "blind" as "workspace",
			instructions: "x",
			prompt: "x",
			tool: { name: "draft", description: "x", input: z.object({}) },
			accept: () => 1,
			failure: "x",
		}),
		{ name: "TrustZoneViolation" },
	);
	assert.equal(requests.length, 0);
});
