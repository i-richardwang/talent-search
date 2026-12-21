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

const FACTS = {
	vocab: {
		companyTag: [],
		level: [],
		recruitment: [],
		education: [],
		schoolTier: [],
		overseas: [],
	},
	streams: [],
	history: [],
	company: {
		industries: [],
		circles: [],
		natures: [],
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
