import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { afterEach, describe, test } from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { embedMany, generateText, isStepCount, tool } from "ai";
import { z } from "zod";
import {
	endpointFault,
	endpointPolicy,
	usageIfAccepted,
} from "#/platform/ai/endpoint";

type Reply =
	| { status: number; headers?: Record<string, string>; body?: unknown }
	| "hang";

async function endpoint(reply: (body: unknown, hit: number) => Reply) {
	const bodies: unknown[] = [];
	const server = createServer(async (req: IncomingMessage, res) => {
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw);
		bodies.push(body);
		const answer = reply(body, bodies.length);
		if (answer === "hang") return;
		res
			.writeHead(answer.status, {
				"content-type": "application/json",
				...answer.headers,
			})
			.end(JSON.stringify(answer.body ?? { error: { message: "不行" } }));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	return {
		url: `http://127.0.0.1:${port}`,
		bodies,
		stop: () =>
			new Promise<void>((done) => {
				server.close(() => done());
				server.closeAllConnections();
			}),
	};
}

const TIMEOUT_MS = 100;
const NOW = { "retry-after-ms": "0" };

const EMBEDDING = {
	object: "list",
	model: "fake",
	data: [{ object: "embedding", index: 0, embedding: [1, 0] }],
	usage: { prompt_tokens: 0, total_tokens: 0 },
};

function completion(message: Record<string, unknown>, finish: string) {
	return {
		id: "c",
		created: 0,
		model: "fake",
		choices: [
			{
				index: 0,
				message: { role: "assistant", ...message },
				finish_reason: finish,
			},
		],
	};
}

function providerAt(url: string, retries: number) {
	return createOpenAICompatible({
		name: "t",
		baseURL: url,
		fetch: endpointPolicy({ timeoutMs: TIMEOUT_MS, retries }),
	});
}

async function failure(run: () => Promise<unknown>) {
	return run().then(
		() => assert.fail("应当失败"),
		(error: unknown) => error,
	);
}

const random = Math.random;
afterEach(() => {
	Math.random = random;
});

describe("每一次请求各自超时、各自重试", () => {
	test("重试等待独立于单次尝试", async () => {
		const server = await endpoint((_body, hit) =>
			hit === 1
				? { status: 429, headers: { "retry-after-ms": "150" } }
				: { status: 200, body: EMBEDDING },
		);
		const request = endpointPolicy({ timeoutMs: TIMEOUT_MS, retries: 1 });
		try {
			const started = Date.now();
			const response = await request(server.url, {
				method: "POST",
				body: "{}",
			});
			assert.deepEqual(await response.json(), EMBEDDING);
			assert.equal(server.bodies.length, 2);
			assert.ok(Date.now() - started >= 150);
		} finally {
			await server.stop();
		}
	});

	test("重试成功后释放调用方的取消监听器", async () => {
		const server = await endpoint((_body, hit) =>
			hit === 1
				? { status: 503, headers: NOW }
				: { status: 200, body: EMBEDDING },
		);
		const controller = new AbortController();
		try {
			const response = await endpointPolicy({
				timeoutMs: TIMEOUT_MS,
				retries: 1,
			})(server.url, {
				method: "POST",
				body: "{}",
				signal: controller.signal,
			});
			await response.json();
			assert.equal(server.bodies.length, 2);
			assert.equal(getEventListeners(controller.signal, "abort").length, 0);
		} finally {
			await server.stop();
		}
	});

	test("第二步超时只重发第二步，第一步不重来", async () => {
		Math.random = () => 0;
		let secondStepTries = 0;
		const server = await endpoint((body) => {
			const { messages } = body as { messages: unknown[] };
			if (messages.length === 1)
				return {
					status: 200,
					body: completion(
						{
							content: null,
							tool_calls: [
								{
									id: "t1",
									type: "function",
									function: { name: "look", arguments: "{}" },
								},
							],
						},
						"tool_calls",
					),
				};
			secondStepTries++;
			return secondStepTries === 1
				? "hang"
				: { status: 200, body: completion({ content: "好" }, "stop") };
		});
		try {
			const result = await generateText({
				model: providerAt(server.url, 2)("fake"),
				tools: {
					look: tool({
						inputSchema: z.object({}),
						execute: async () => "查到了",
					}),
				},
				stopWhen: isStepCount(2),
				prompt: "做过算法的人",
				maxRetries: 0,
			});
			assert.equal(result.text, "好");
			const firstStep = server.bodies.filter(
				(b) => (b as { messages: unknown[] }).messages.length === 1,
			);
			assert.equal(firstStep.length, 1);
			assert.equal(secondStepTries, 2);
		} finally {
			await server.stop();
		}
	});

	test("限流按 Retry-After 等了再发，答上就用", async () => {
		const server = await endpoint((_body, hit) =>
			hit === 1
				? { status: 429, headers: NOW }
				: { status: 200, body: EMBEDDING },
		);
		try {
			const started = Date.now();
			const { embeddings } = await embedMany({
				model: providerAt(server.url, 2).embeddingModel("fake"),
				values: ["a"],
				maxRetries: 0,
			});
			assert.deepEqual(embeddings, [[1, 0]]);
			assert.equal(server.bodies.length, 2);
			assert.ok(Date.now() - started < 1_000);
		} finally {
			await server.stop();
		}
	});

	test("次数用完还是超时：重发 retries 次，交出来的是超时", async () => {
		Math.random = () => 0;
		const server = await endpoint(() => "hang");
		try {
			const error = await failure(() =>
				embedMany({
					model: providerAt(server.url, 2).embeddingModel("fake"),
					values: ["a"],
					maxRetries: 0,
				}),
			);
			assert.equal(server.bodies.length, 3);
			assert.equal(endpointFault(error), "timeout");
		} finally {
			await server.stop();
		}
	});

	test("5xx 用完次数，交出来的是带状态码的端点错误，认作端点报错", async () => {
		const server = await endpoint(() => ({ status: 503, headers: NOW }));
		try {
			const error = await failure(() =>
				embedMany({
					model: providerAt(server.url, 1).embeddingModel("fake"),
					values: ["a"],
					maxRetries: 0,
				}),
			);
			assert.equal(server.bodies.length, 2);
			assert.equal(endpointFault(error), "rejected");
		} finally {
			await server.stop();
		}
	});

	test("400 一次都不重发", async () => {
		const server = await endpoint(() => ({ status: 400 }));
		try {
			const error = await failure(() =>
				embedMany({
					model: providerAt(server.url, 3).embeddingModel("fake"),
					values: ["a"],
					maxRetries: 0,
				}),
			);
			assert.equal(server.bodies.length, 1);
			assert.equal(endpointFault(error), "rejected");
		} finally {
			await server.stop();
		}
	});

	test("整次调用的时限到了就停，退避中也不再重发", async () => {
		Math.random = () => 0.9;
		const server = await endpoint(() => ({ status: 503 }));
		try {
			const started = Date.now();
			const error = await failure(() =>
				generateText({
					model: providerAt(server.url, 5)("fake"),
					prompt: "做过算法的人",
					timeout: TIMEOUT_MS,
					maxRetries: 0,
				}),
			);
			assert.ok(Date.now() - started < 1_000);
			assert.equal(server.bodies.length, 1);
			assert.equal((error as Error).name, "TimeoutError");
		} finally {
			await server.stop();
		}
	});

	test("连不上也重发，用完认作连不上", async () => {
		const server = await endpoint(() => ({ status: 200, body: EMBEDDING }));
		const { url } = server;
		await server.stop();
		Math.random = () => 0;
		let resent = 0;
		const request = endpointPolicy({
			timeoutMs: TIMEOUT_MS,
			retries: 2,
			onRetry: () => resent++,
		});
		const error = await failure(() =>
			embedMany({
				model: createOpenAICompatible({
					name: "t",
					baseURL: url,
					fetch: request,
				}).embeddingModel("fake"),
				values: ["a"],
				maxRetries: 0,
			}),
		);
		assert.equal(resent, 2);
		assert.equal(endpointFault(error), "unreachable");
	});

	test("DNS 与 TLS 失败也认作连不上；代码自己的 TypeError 不算", async () => {
		const original = globalThis.fetch;
		try {
			for (const [code, message] of [
				["ETIMEOUT", "getaddrinfo ETIMEOUT llm.invalid"],
				["EPROTO", "The TLS handshake failed"],
			] as const) {
				globalThis.fetch = (async () => {
					throw Object.assign(new TypeError(message), { code });
				}) as unknown as typeof fetch;
				const error = await failure(() =>
					generateText({
						model: providerAt("http://llm.invalid/v1", 0)("fake"),
						prompt: "做过算法的人",
						maxRetries: 0,
					}),
				);
				assert.equal(endpointFault(error), "unreachable", code);
			}
		} finally {
			globalThis.fetch = original;
		}
		assert.equal(endpointFault(new TypeError("x is not a function")), null);
	});

	test("重发前的等待是全抖动指数退避：超时后也等，上限逐次翻倍", async () => {
		const server = await endpoint(() => "hang");
		// 第 n 次退避取 0 到 2^n × 2 秒之间：抽到 0.05 时依次等 100、200 毫秒。
		Math.random = () => 0.05;
		const resentAt: number[] = [];
		const started = Date.now();
		try {
			await failure(() =>
				endpointPolicy({
					timeoutMs: TIMEOUT_MS,
					retries: 2,
					onRetry: () => resentAt.push(Date.now() - started),
				})(server.url, { method: "POST", body: "{}" }),
			);
			const [first = 0, second = 0] = resentAt;
			assert.equal(resentAt.length, 2);
			assert.ok(first >= 195, `第一次重发在 ${first} 毫秒`);
			assert.ok(second - first >= 295, `第二次又隔了 ${second - first} 毫秒`);
		} finally {
			await server.stop();
		}
	});
});

describe("流式回答顺带要用量", () => {
	const ask = (url: string) =>
		usageIfAccepted(fetch)(url, {
			method: "POST",
			body: JSON.stringify({
				stream: true,
				stream_options: { include_usage: true },
			}),
		});
	const asked = (bodies: unknown[]) =>
		bodies.map((body) => "stream_options" in (body as object));

	test("网关不认就去掉重发，之后不再带；别的参数错误原样退回", async () => {
		const strict = await endpoint((body) =>
			"stream_options" in (body as object)
				? {
						status: 400,
						body: { error: { message: "Unknown parameter: stream_options" } },
					}
				: { status: 200, body: EMBEDDING },
		);
		const broken = await endpoint(() => ({ status: 400 }));
		try {
			assert.equal((await ask(strict.url)).status, 200);
			assert.equal((await ask(strict.url)).status, 200);
			assert.deepEqual(asked(strict.bodies), [true, false, false]);
			assert.equal((await ask(broken.url)).status, 400);
			assert.deepEqual(asked(broken.bodies), [true]);
		} finally {
			await strict.stop();
			await broken.stop();
		}
	});
});
