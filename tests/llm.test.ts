import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

// 模型路由按调用时的环境变量解析端点；指向不可达端口 1 以触发连接失败
process.env.LLM_BASE_URL = "http://127.0.0.1:1";
process.env.LLM_MODEL = "fake";
const { understand, UnansweredError } = await import(
	"#/agents/search/understand"
);
const { endpointFault } = await import("#/platform/ai/endpoint");
const { APICallError, tool } = await import("ai");

const NONE = { values: [], suppressed: 0 };

const FACTS = {
	vocab: {
		companyTag: NONE,
		level: NONE,
		recruitment: NONE,
		education: NONE,
		schoolTier: NONE,
		overseas: NONE,
	},
	streams: [],
	history: [],
	company: {
		industries: [],
		circles: NONE,
		natures: NONE,
		segments: 0,
		recognized: 0,
		labelled: 0,
	},
};

const STUB_AGENT = {
	base: [],
	tools: {
		submit: tool({ inputSchema: z.object({}), execute: async () => "" }),
	},
	passed: () => false,
	answer: () => null,
} as never;

test("端点连不上时抛给调用方，不返回一份假理解；认作 unreachable：那句话根本没被读过", async () => {
	const error = await understand("做过算法的人", FACTS, STUB_AGENT).catch(
		(e) => e,
	);
	assert.ok(error instanceof Error);
	assert.equal(endpointFault(error), "unreachable");
});

test("端点答了一个 HTTP 错误认作 rejected", () => {
	const denied = new APICallError({
		message: "Unauthorized",
		url: "http://gateway/v1/chat/completions",
		requestBodyValues: {},
		statusCode: 401,
	});
	assert.equal(endpointFault(denied), "rejected");
});

test("端点答了但没按约定作答，不是端点的错", () => {
	assert.equal(endpointFault(new UnansweredError("没有合法对象")), null);
	assert.equal(endpointFault(new Error("别的意外")), null);
});

test("端点没理会必须调用工具、只回了正文，算没作答，不算意外", async () => {
	const original = globalThis.fetch;
	globalThis.fetch = async () =>
		Response.json({
			id: "c",
			created: 0,
			model: "fake",
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: "我觉得应该找算法" },
					finish_reason: "stop",
				},
			],
		});
	try {
		const error = await understand("做过算法的人", FACTS, STUB_AGENT).catch(
			(e) => e,
		);
		assert.ok(error instanceof UnansweredError, String(error));
		assert.match(error.message, /finishReason=stop/);
		assert.match(error.message, /我觉得应该找算法/);
		assert.equal(endpointFault(error), null);
	} finally {
		globalThis.fetch = original;
	}
});

/** 每一步都去查目录、从不提交的模型；delayMs 是每次答复要的时间。 */
function wandering(delayMs = 0) {
	const requests: {
		tools: { function: { name: string } }[];
		tool_choice?: unknown;
	}[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
		const request = JSON.parse(String(init?.body));
		requests.push(request);
		await new Promise((resolve, reject) => {
			setTimeout(resolve, delayMs);
			init?.signal?.addEventListener("abort", () =>
				reject(init.signal?.reason),
			);
		});
		const name = request.tools[0].function.name;
		return Response.json({
			id: "c",
			created: 0,
			model: "fake",
			choices: [
				{
					index: 0,
					message: {
						role: "assistant",
						content: null,
						tool_calls: ["a", "b"].map((id) => ({
							id: `${requests.length}-${id}`,
							type: "function",
							function: { name, arguments: "{}" },
						})),
					},
					finish_reason: "tool_calls",
				},
			],
		});
	}) as typeof fetch;
	return { requests, restore: () => (globalThis.fetch = original) };
}

test("查询类工具同一步里并行；最后一步只留提交并要求必须调用工具，不按名强制", async () => {
	const { requests, restore } = wandering();
	let running = 0;
	let peak = 0;
	const agent = {
		base: [],
		tools: {
			discover: tool({
				inputSchema: z.object({}),
				execute: async () => {
					peak = Math.max(peak, ++running);
					await new Promise((resolve) => setTimeout(resolve, 5));
					running--;
					return "";
				},
			}),
			submit: tool({
				inputSchema: z.object({}),
				execute: async () => "没通过",
			}),
		},
		passed: () => false,
		answer: () => null,
	} as never;
	try {
		await assert.rejects(
			understand("做过算法的人", FACTS, agent),
			UnansweredError,
		);
	} finally {
		restore();
	}
	assert.equal(peak, 2);
	assert.equal(requests.length, 10);
	assert.deepEqual(
		requests.at(-1)?.tools.map((t) => t.function.name),
		["submit"],
	);
	assert.ok(requests.every((r) => r.tool_choice === "required"));
});

test("整次理解有总时限：模型一步步都答得上来，也不会一直绕下去", async () => {
	const { requests, restore } = wandering(60);
	process.env.LLM_UNDERSTAND_TIMEOUT_MS = "200";
	const started = Date.now();
	try {
		const error = await understand("做过算法的人", FACTS, STUB_AGENT).catch(
			(e) => e,
		);
		assert.equal(endpointFault(error), "timeout");
		assert.ok(Date.now() - started < 500);
		assert.ok(requests.length < 10);
	} finally {
		restore();
		delete process.env.LLM_UNDERSTAND_TIMEOUT_MS;
	}
});
