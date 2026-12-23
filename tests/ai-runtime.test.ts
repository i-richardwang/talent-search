import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { tool } from "ai";
import { z } from "zod";
import type { ModelCallRecord } from "#/platform/ai/telemetry";

process.env.LLM_BASE_URL = "http://llm.invalid/v1";
process.env.LLM_MODEL = "fake";
for (const key of ["COPILOT_BASE_URL", "COPILOT_MODEL"])
	delete process.env[key];

const { leadingObject } = await import("#/platform/ai/repair");
const { Rejected, runAgent, runStructured } = await import(
	"#/platform/ai/runtime"
);
const { observeModelCalls } = await import("#/platform/ai/telemetry");
const { assessSegments } = await import("#/agents/search/assess");

type Request = {
	messages: {
		role: string;
		content: unknown;
		tool_calls?: { id: string }[];
		tool_call_id?: string;
	}[];
	tool_choice?: unknown;
	temperature?: number;
};
type Reply =
	| { text: string }
	| { calls: [name: string, args: string][] }
	| { status: number };

const original = globalThis.fetch;
const random = Math.random;
afterEach(() => {
	globalThis.fetch = original;
	Math.random = random;
	observeModelCalls(null);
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
			usage: {
				prompt_tokens: 100,
				completion_tokens: 10,
				total_tokens: 110,
				prompt_tokens_details: { cached_tokens: 40 },
			},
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
		{
			calls: [
				[
					"assess",
					'{"items":[{"n":1,"verdict":"unfit","reason":"只做过销售"}]}}}',
				],
			],
		},
	]);
	const results = await assessSegments({
		version: "synthetic",
		criterion: "设备巡检",
		segments: [
			{
				personId: "synthetic",
				content: "runtime-repair",
				text: "岗位：销售",
				hasDescription: false,
			},
		],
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
		profile: "copilot",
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
			profile: "copilot",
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

const draft = (
	over: {
		attempts?: number;
		force?: "required";
		redact?: (text: string) => string;
	} = {},
) =>
	runStructured({
		profile: "copilot",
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
		failure: "没给正数",
		...over,
	});

test("只回正文、没调用工具的：把原话和要求接在提问后面重答，不是原样再问一遍", async () => {
	const requests = replaying([
		{ text: "我觉得是三" },
		{ calls: [["draft", '{"n":3}']] },
	]);
	assert.equal(await draft({ force: "required" }), 3);
	const [, assistant, feedback] = (requests[1]?.messages ?? []).filter(
		(m) => m.role !== "system",
	);
	assert.equal(requests[1]?.messages.length, 4);
	assert.equal(assistant?.role, "assistant");
	assert.equal(assistant?.content, "我觉得是三");
	assert.equal(feedback?.role, "user");
	assert.match(JSON.stringify(feedback?.content), /仅调用一次 draft/);
});

test("交还原回答时先遮：正文、嵌套字段、字段名、数字身份号与整段参数都算，结构与回执不变", async () => {
	const redact = (text: string) =>
		text
			.replaceAll("合成某甲", "***")
			.replaceAll("1008611", "***")
			.replaceAll("13800000000", "***");
	for (const [reply, echoed] of [
		[{ text: "合成某甲是三" }, /\*\*\*是三/],
		[
			{
				calls: [
					[
						"draft",
						'{"n":"缺","合成某甲":[{"写着":"合成某甲","工号":1008611,"手机":13800000000,"个数":7}]}',
					],
				] as [string, string][],
			},
			/\*\*\*.*写着.*\*\*\*.*工号.*\*\*\*.*手机.*\*\*\*.*个数.*7/,
		],
		[{ calls: [["draft", '"合成某甲"']] as [string, string][] }, /\*\*\*/],
	] as const) {
		const requests = replaying([
			reply as Reply,
			{ calls: [["draft", '{"n":3}']] },
		]);
		assert.equal(await draft({ redact }), 3);
		assert.equal(requests.length, 2);
		const second = JSON.stringify(requests[1]?.messages);
		assert.doesNotMatch(second, /合成某甲|1008611|13800000000/);
		assert.match(second, echoed);
	}
});

test("一次交了多份的：每份都有对应的回执，说明只能交一份", async () => {
	const requests = replaying([
		{
			calls: [
				["draft", '{"n":1}'],
				["draft", '{"n":2}'],
			],
		},
		{ calls: [["draft", '{"n":3}']] },
	]);
	assert.equal(await draft(), 3);
	const messages = requests[1]?.messages ?? [];
	const asked = messages.find((m) => m.role === "assistant")?.tool_calls;
	const receipts = messages.filter((m) => m.role === "tool");
	assert.equal(asked?.length, 2);
	assert.deepEqual(
		receipts.map((m) => m.tool_call_id),
		asked?.map((call) => call.id),
	);
	for (const receipt of receipts)
		assert.match(JSON.stringify(receipt.content), /仅调用一次 draft/);
});

test("温度缺省为 0；设成 default 时请求里不带这个参数", async () => {
	const requests = replaying([{ calls: [["draft", '{"n":3}']] }]);
	await draft();
	assert.equal(requests[0]?.temperature, 0);
	process.env.LLM_TEMPERATURE = "default";
	try {
		await draft();
		assert.ok(requests[1] && !("temperature" in requests[1]));
	} finally {
		delete process.env.LLM_TEMPERATURE;
	}
});

describe("模型调用的度量", () => {
	const observed = () => {
		const records: ModelCallRecord[] = [];
		observeModelCalls((record) => records.push(record));
		return records;
	};
	const measured = (records: ModelCallRecord[]) =>
		records.map(({ latencyMs, ...rest }) => {
			assert.ok(Number.isInteger(latencyMs) && latencyMs >= 0);
			return rest;
		});

	test("多步对话记一次：步数与用量累加，参数修过也记下", async () => {
		const records = observed();
		replaying([{ calls: [["note", '{"word":"巡检"}}']] }, { text: "记好了" }]);
		await runAgent({
			profile: "understanding",
			zone: "blind",
			instructions: "记下关键词",
			prompt: "巡检",
			tools: {
				note: tool({
					inputSchema: z.object({ word: z.string() }),
					execute: async () => ({ ok: true }),
				}),
			},
			maxSteps: 3,
		});
		assert.deepEqual(measured(records), [
			{
				operation: "agent",
				profile: "understanding",
				zone: "blind",
				model: "fake",
				steps: 2,
				retries: 0,
				repaired: true,
				usage: { inputTokens: 200, outputTokens: 20, cachedTokens: 80 },
				fault: null,
			},
		]);
	});

	test("流式对话同样记到用量：请求里要求端点回报", async () => {
		const records = observed();
		const bodies: { stream_options?: unknown }[] = [];
		globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
			bodies.push(JSON.parse(String(init?.body)));
			const chunk = (over: object) =>
				`data: ${JSON.stringify({ id: "c", created: 0, model: "fake", choices: [], ...over })}\n\n`;
			return new Response(
				[
					chunk({
						choices: [
							{ index: 0, delta: { role: "assistant", content: "好" } },
						],
					}),
					chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
					chunk({
						usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 },
					}),
					"data: [DONE]\n\n",
				].join(""),
				{ headers: { "content-type": "text/event-stream" } },
			);
		}) as typeof fetch;
		const outcome = await runAgent({
			profile: "copilot",
			zone: "workspace",
			instructions: "x",
			prompt: "x",
			tools: {},
			maxSteps: 1,
			stream: true,
		});
		assert.equal(outcome.text, "好");
		assert.deepEqual(bodies[0]?.stream_options, { include_usage: true });
		const [record] = measured(records);
		assert.equal(record?.steps, 1);
		assert.equal(record?.usage.inputTokens, 7);
		assert.equal(record?.usage.outputTokens, 2);
	});

	test("结构化抽取记下重发次数与纠正后的答复次数；没答上来、被拒绝、中止各有各的原因", async () => {
		const records = observed();
		Math.random = () => 0;
		replaying([
			{ status: 503 },
			{ calls: [["draft", '{"n":0}']] },
			{ calls: [["draft", '{"n":3}']] },
		]);
		await draft();
		replaying([{ calls: [["draft", '{"n":0}']] }]);
		await assert.rejects(draft());
		replaying([{ status: 400 }]);
		await assert.rejects(draft());
		assert.deepEqual(
			measured(records).map(({ operation, steps, retries, fault }) => [
				operation,
				steps,
				retries,
				fault,
			]),
			[
				["structured", 2, 1, null],
				["structured", 2, 0, "unanswered"],
				["structured", 0, 0, "rejected"],
			],
		);
		assert.deepEqual(records[2]?.usage, {
			inputTokens: null,
			outputTokens: null,
			cachedTokens: null,
		});
	});

	test("度量里没有提示词、回答与人员信息；观察者出错不影响调用", async () => {
		const seen: string[] = [];
		observeModelCalls((record) => {
			seen.push(JSON.stringify(record));
			throw new Error("合成的观察者故障");
		});
		const logged = console.error;
		console.error = () => {};
		try {
			replaying([{ calls: [["draft", '{"n":3}']] }]);
			assert.equal(await draft(), 3);
		} finally {
			console.error = logged;
		}
		assert.equal(seen.length, 1);
		assert.doesNotMatch(seen[0] ?? "", /给个数|给一个正数|"n"/);
	});
});
