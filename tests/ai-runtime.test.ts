import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";
import { tool } from "ai";
import { z } from "zod";
import type { EmitEvent } from "#/platform/ai/runtime";
import type { ModelCallRecord } from "#/platform/ai/telemetry";

process.env.LLM_BASE_URL = "http://llm.invalid/v1";
process.env.LLM_MODEL = "fake";
for (const key of ["COPILOT_BASE_URL", "COPILOT_MODEL"])
	delete process.env[key];

const { WorkspacePrivacy } = await import("#/platform/ai/workspace-privacy");
const { setPiiDetectorForTests } = await import("#/platform/ai/pii-guard");
setPiiDetectorForTests(async (texts) => texts.map(() => []));
const { leadingObject } = await import("#/platform/ai/repair");
const {
	faultOf,
	Rejected,
	runAgent,
	runStructured,
	runStructuredStream,
	Unanswered,
} = await import("#/platform/ai/runtime");
const { logModelCall, observeModelCalls } = await import(
	"#/platform/ai/telemetry"
);
const { assessSegments } = await import("#/agents/search/assess");
const { probeModel } = await import("#/agents/probe");

type Request = {
	stream?: boolean;
	response_format?: {
		type: string;
		json_schema: {
			schema: {
				properties: {
					elements: {
						maxItems: number;
						items: { properties: Record<string, unknown>; required: string[] };
					};
				};
			};
		};
	};
	messages: {
		role: string;
		content: unknown;
		tool_calls?: { id: string }[];
		tool_call_id?: string;
	}[];
	tool_choice?: unknown;
	temperature?: number;
	max_tokens?: number;
	reasoning_effort?: string;
	chat_template_kwargs?: unknown;
	enable_thinking?: boolean;
	thinking?: unknown;
};
type Reply = (
	| { text: string; finish?: string }
	| { stream: (request: Request, signal: AbortSignal) => Response }
	| { calls: [name: string, args: string][] }
	| { status: number; message?: string }
	| { hang: true }
) & {
	delayMs?: number;
	/** 端点回报的思考用量；不给就是没有回报。 */
	reasoningTokens?: number;
	/** 答复里的思考内容。 */
	reasoning?: string;
};

const original = globalThis.fetch;
const random = Math.random;
afterEach(() => {
	globalThis.fetch = original;
	Math.random = random;
	observeModelCalls(null);
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const untilAborted = (signal: AbortSignal | null | undefined) =>
	new Promise<never>((_resolve, reject) => {
		signal?.addEventListener("abort", () => reject(signal.reason));
	});

/** 临时改环境变量，跑完还原。 */
async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>) {
	const saved = Object.keys(env).map((key) => [key, process.env[key]] as const);
	Object.assign(process.env, env);
	try {
		return await run();
	} finally {
		for (const [key, value] of saved)
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
	}
}

/** 按顺序回放模型应答，记录每次请求体。 */
function replaying(replies: Reply[]) {
	const requests: Request[] = [];
	globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
		requests.push(JSON.parse(String(init?.body)));
		const reply = replies[Math.min(requests.length, replies.length) - 1];
		if (reply && "hang" in reply) return untilAborted(init?.signal);
		if (reply?.delayMs)
			await Promise.race([sleep(reply.delayMs), untilAborted(init?.signal)]);
		if (!reply || "status" in reply)
			return Response.json(
				reply?.message ? { error: { message: reply.message } } : {},
				{ status: reply?.status ?? 500 },
			);
		if ("stream" in reply) {
			const request = requests.at(-1);
			assert.ok(request?.stream && init?.signal);
			return reply.stream(request, init.signal);
		}
		const thought = reply.reasoning && { reasoning_content: reply.reasoning };
		const message =
			"text" in reply
				? { role: "assistant", content: reply.text, ...thought }
				: {
						role: "assistant",
						content: null,
						...thought,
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
					finish_reason:
						"text" in reply ? (reply.finish ?? "stop") : "tool_calls",
				},
			],
			usage: {
				prompt_tokens: 100,
				completion_tokens: 10,
				total_tokens: 110,
				prompt_tokens_details: { cached_tokens: 40 },
				...(reply.reasoningTokens !== undefined && {
					completion_tokens_details: {
						reasoning_tokens: reply.reasoningTokens,
					},
				}),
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

test("结构化抽取自动修复末尾多余括号", async () => {
	const requests = replaying([{ calls: [["draft", '{"n":3}}}']] }]);
	assert.equal(await draft(), 3);
	assert.equal(requests.length, 1);
});

function textFrame(content: string, finish_reason: string | null = null) {
	const chunk = {
		id: "c",
		created: 0,
		model: "fake",
		choices: [{ index: 0, delta: { content }, finish_reason }],
	};
	return `data: ${JSON.stringify(chunk)}\n\n`;
}

const eventHeaders = { headers: { "content-type": "text/event-stream" } };

function lastFrames(content: string, reason = "stop") {
	return `${textFrame(content)}${textFrame("", reason)}data: [DONE]\n\n`;
}

function finishedStream(content: string, reason = "stop") {
	return new Response(lastFrames(content, reason), eventHeaders);
}

describe("逐条结构化输出", () => {
	const read = (
		onElement: (item: { n: number }) => void,
		abortSignal?: AbortSignal,
	) =>
		runStructuredStream({
			profile: "assess",
			zone: "blind",
			instructions: "逐项给出编号",
			prompt: "给两个编号",
			element: z.object({ n: z.int() }),
			count: 2,
			onElement,
			abortSignal,
			failure: "编号未完成",
		});

	function paused() {
		const encoder = new TextEncoder();
		const tail = Promise.withResolvers<void>();
		const stopped = Promise.withResolvers<void>();
		const requests = replaying([
			{
				stream: (_, signal) =>
					new Response(
						new ReadableStream({
							start(controller) {
								signal.addEventListener("abort", () => {
									stopped.resolve();
									controller.error(signal.reason);
								});
								controller.enqueue(
									encoder.encode(textFrame('{"elements":[{"n":1},{"n":')),
								);
								void tail.promise.then(() => {
									controller.enqueue(encoder.encode(lastFrames("2}]}")));
									controller.close();
								});
							},
						}),
						eventHeaders,
					),
			},
		]);
		return { requests, stopped: stopped.promise, finish: tail.resolve };
	}

	test("同一次请求内先收到完整的第一条，余下响应随后才放行", async () => {
		const { requests, finish } = paused();
		const seen: number[] = [];
		const first = Promise.withResolvers<void>();
		const running = read(({ n }) => {
			seen.push(n);
			first.resolve();
		});
		await Promise.race([first.promise, running]);
		assert.deepEqual(seen, [1]);
		finish();
		await running;
		assert.deepEqual(seen, [1, 2]);
		assert.equal(requests.length, 1);
		const format = requests[0]?.response_format;
		assert.equal(format?.type, "json_schema");
		assert.equal(format?.json_schema.schema.properties.elements.maxItems, 2);
	});

	test("消费者拒收时直接中止上游，不等剩余元素", async () => {
		const { requests, stopped } = paused();
		const refusal = new Unanswered("编号重复");
		await assert.rejects(
			read(() => {
				throw refusal;
			}),
			(error) => error === refusal,
		);
		await stopped;
		assert.equal(requests.length, 1);
	});

	test("收到第一条后调用方中止，不把流当成正常结束", async () => {
		const { requests, stopped } = paused();
		const stop = new AbortController();
		await assert.rejects(
			read(() => stop.abort(), stop.signal),
			{ name: "AbortError" },
		);
		await stopped;
		assert.equal(requests.length, 1);
	});

	test("无效元素、超量与缺项算作未答，不重发已交付元素", async () => {
		for (const items of [[1, "坏"], [1, 2, 3], [1]]) {
			const requests = replaying([
				{
					stream: () =>
						finishedStream(
							JSON.stringify({ elements: items.map((n) => ({ n })) }),
						),
				},
			]);
			const seen: number[] = [];
			await assert.rejects(
				read(({ n }) => seen.push(n)),
				Unanswered,
			);
			assert.equal(seen[0], 1);
			assert.deepEqual(seen, [1, 2].slice(0, seen.length));
			assert.equal(requests.length, 1);
		}
	});

	test("传输层坏帧后的元素不能继续交付，也不能当成漏答重试", async () => {
		const requests = replaying([
			{
				stream: () =>
					new Response(
						`data: {}\n\n${lastFrames('{"elements":[{"n":1},{"n":2}]}')}`,
						eventHeaders,
					),
			},
		]);
		const seen: number[] = [];
		await assert.rejects(
			read(({ n }) => seen.push(n)),
			(error) => !(error instanceof Unanswered),
		);
		assert.deepEqual(seen, []);
		assert.equal(requests.length, 1);
	});

	test("截断与身份拒绝区别于正常结束的漏答", async () => {
		const requests = replaying([
			{ stream: () => finishedStream('{"elements":[{"n":1},{"n":', "length") },
			{ status: 401 },
		]);
		const seen: number[] = [];
		await assert.rejects(
			read(({ n }) => seen.push(n)),
			(error) => error instanceof Error && !(error instanceof Unanswered),
		);
		assert.deepEqual(seen, [1]);
		await assert.rejects(
			read(() => {}),
			(error) => faultOf(error) === "rejected",
		);
		assert.equal(requests.length, 2);
	});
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

describe("工具抛出未处理的异常", () => {
	const LEAKED = "Failed query: select 1 params: SYN-PERSON-1";
	const failing = (stream = false) => {
		const broken = new Error(LEAKED);
		const later = mock.fn(async () => ({ ok: true }));
		const events: string[] = [];
		const run = (maxSteps: number, done?: () => boolean) =>
			runAgent({
				profile: "understanding",
				zone: "blind",
				instructions: "x",
				prompt: "x",
				stream,
				tools: {
					lookup: tool({
						inputSchema: z.object({}),
						execute: async (): Promise<string> => {
							throw broken;
						},
					}),
					later: tool({ inputSchema: z.object({}), execute: later }),
				},
				maxSteps,
				done,
				onEvent: (event) => {
					events.push(
						event.type === "error" ? `error:${event.fault}` : event.type,
					);
				},
			});
		return { broken, later, events, run };
	};
	const both: Reply = {
		calls: [
			["lookup", "{}"],
			["later", "{}"],
		],
	};

	test("停掉整次对话并把原始异常抛给调用方：不再请求模型，排在后面的工具也不做", async () => {
		const requests = replaying([both, { text: "收到" }]);
		const { broken, later, events, run } = failing();
		await assert.rejects(run(5), (error) => error === broken);
		assert.equal(requests.length, 1);
		assert.equal(later.mock.callCount(), 0);
		assert.equal(events.at(-1), "error:invalid", "不说成有人叫停");
		assert.doesNotMatch(JSON.stringify(requests), /SYN-PERSON|error-text/);
	});

	test("恰好是最后一步、或调用方的终态已满足时，也不当成正常结束", async () => {
		for (const [maxSteps, done] of [
			[1, undefined],
			[5, () => true],
		] as const) {
			replaying([{ calls: [["lookup", "{}"]] }]);
			const { broken, run } = failing();
			await assert.rejects(run(maxSteps, done), (error) => error === broken);
		}
	});

	test("流式对话同样只发一次请求，抛出的是原始异常而不是中止", async () => {
		const bodies: string[] = [];
		globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
			bodies.push(String(init?.body));
			const chunk = (delta: object, finish: string | null) =>
				`data: ${JSON.stringify({ id: "c", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
			const call = {
				index: 0,
				id: "call-0",
				type: "function",
				function: { name: "lookup", arguments: "{}" },
			};
			return new Response(
				[
					chunk({ role: "assistant", tool_calls: [call] }, null),
					chunk({}, "tool_calls"),
					"data: [DONE]\n\n",
				].join(""),
				{ headers: { "content-type": "text/event-stream" } },
			);
		}) as typeof fetch;
		const { broken, events, run } = failing(true);
		await assert.rejects(run(5), (error) => error === broken);
		assert.equal(bodies.length, 1);
		assert.equal(events.at(-1), "error:invalid");
	});

	test("非流式并发工具一个失败、另一个不响应中止：立刻退出不挂住，终态后不再发 tool_end", async () => {
		const broken = new Error(LEAKED);
		const requests = replaying([
			{
				calls: [
					["boom", "{}"],
					["stuck", "{}"],
				],
			},
			{ text: "不应到达" },
		]);
		const events: string[] = [];
		const started = performance.now();
		await assert.rejects(
			runAgent({
				profile: "understanding",
				zone: "blind",
				instructions: "x",
				prompt: "x",
				toolCallConcurrency: 4,
				maxSteps: 3,
				tools: {
					boom: tool({
						inputSchema: z.object({}),
						execute: async (): Promise<string> => {
							await new Promise((r) => setTimeout(r, 10));
							throw broken;
						},
					}),
					stuck: tool({
						inputSchema: z.object({}),
						execute: () => new Promise<string>(() => {}),
					}),
				},
				onEvent: (event) => {
					events.push(
						event.type === "error" ? `error:${event.fault}` : event.type,
					);
				},
			}),
			(error) => error === broken,
		);
		assert.ok(
			performance.now() - started < 500,
			"并行挂起工具应随中止立刻结束，不能拖到超时",
		);
		assert.equal(requests.length, 1);
		assert.equal(events.at(-1), "error:invalid");
		assert.equal(
			events.indexOf("error:invalid"),
			events.length - 1,
			"终态 error 之后不应再发出 tool_end",
		);
	});

	test("保留 AsyncIterable 工具契约：正常产出值且内部抛错时同样立刻中止", async () => {
		const requests = replaying([{ calls: [["gen", "{}"]] }, { text: "完成" }]);
		let ran = false;
		const outcome = await runAgent({
			profile: "understanding",
			zone: "blind",
			instructions: "x",
			prompt: "x",
			maxSteps: 3,
			tools: {
				gen: tool({
					inputSchema: z.object({}),
					execute: async function* () {
						ran = true;
						yield "阶段一";
						yield "最终值";
					},
				}),
			},
		});
		assert.equal(ran, true);
		assert.equal(outcome.text, "完成");
		assert.equal(requests.length, 2);

		const broken = new Error(LEAKED);
		const failedReqs = replaying([
			{ calls: [["gen", "{}"]] },
			{ text: "不应到达" },
		]);
		await assert.rejects(
			runAgent({
				profile: "understanding",
				zone: "blind",
				instructions: "x",
				prompt: "x",
				maxSteps: 3,
				tools: {
					gen: tool({
						inputSchema: z.object({}),
						execute: async function* () {
							yield "阶段一";
							throw broken;
						},
					}),
				},
			}),
			(error) => error === broken,
		);
		assert.equal(failedReqs.length, 1);

		const initBroken = new Error(LEAKED);
		const initReqs = replaying([
			{ calls: [["gen", "{}"]] },
			{ text: "不应到达" },
		]);
		const initEvents: string[] = [];
		await assert.rejects(
			runAgent({
				profile: "understanding",
				zone: "blind",
				instructions: "x",
				prompt: "x",
				maxSteps: 3,
				tools: {
					gen: tool({
						inputSchema: z.object({}),
						execute: () => ({
							[Symbol.asyncIterator]() {
								throw initBroken;
							},
						}),
					}),
				},
				onEvent: (event) => {
					initEvents.push(
						event.type === "error" ? `error:${event.fault}` : event.type,
					);
				},
			}),
			(error) => error === initBroken,
		);
		assert.equal(initReqs.length, 1);
		assert.doesNotMatch(JSON.stringify(initReqs), /SYN-PERSON|error-text/);
		assert.equal(initEvents.at(-1), "error:invalid");
	});

	test("非流式末步或终态已满足时，挂起工具被调用方取消或到总时限都不当成成功", async () => {
		for (const [maxSteps, done] of [
			[1, undefined],
			[5, () => true],
		] as const) {
			const stop = new AbortController();
			replaying([{ calls: [["stuck", "{}"]] }]);
			const events: string[] = [];
			setTimeout(() => stop.abort(), 15);
			await assert.rejects(
				runAgent({
					profile: "understanding",
					zone: "blind",
					instructions: "x",
					prompt: "x",
					maxSteps,
					done,
					abortSignal: stop.signal,
					tools: {
						stuck: tool({
							inputSchema: z.object({}),
							execute: () => new Promise<string>(() => {}),
						}),
					},
					onEvent: (event) => {
						events.push(
							event.type === "error" ? `error:${event.fault}` : event.type,
						);
					},
				}),
			);
			assert.equal(events.at(-1), "error:aborted");
			assert.ok(!events.includes("done"));
		}

		for (const [maxSteps, done] of [
			[1, undefined],
			[5, () => true],
		] as const) {
			await withEnv({ LLM_UNDERSTAND_TIMEOUT_MS: "25" }, async () => {
				replaying([{ calls: [["stuck", "{}"]] }]);
				const events: string[] = [];
				await assert.rejects(
					runAgent({
						profile: "understanding",
						zone: "blind",
						instructions: "x",
						prompt: "x",
						maxSteps,
						done,
						tools: {
							stuck: tool({
								inputSchema: z.object({}),
								execute: () => new Promise<string>(() => {}),
							}),
						},
						onEvent: (event) => {
							events.push(
								event.type === "error" ? `error:${event.fault}` : event.type,
							);
						},
					}),
				);
				assert.equal(events.at(-1), "error:timeout");
				assert.ok(!events.includes("done"));
			});
		}
	});

	test("调用方已经叫停时仍报已停止", async () => {
		const stop = new AbortController();
		replaying([{ calls: [["wait", "{}"]] }]);
		const faults: string[] = [];
		await assert.rejects(
			runAgent({
				profile: "understanding",
				zone: "blind",
				instructions: "x",
				prompt: "x",
				abortSignal: stop.signal,
				tools: {
					wait: tool({
						inputSchema: z.object({}),
						execute: async (_input, { abortSignal }) => {
							stop.abort();
							abortSignal?.throwIfAborted();
						},
					}),
				},
				maxSteps: 3,
				onEvent: (event) => {
					if (event.type === "error") faults.push(event.fault);
				},
			}),
		);
		assert.deepEqual(faults, ["aborted"]);
	});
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
		privacy: new WorkspacePrivacy(),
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
			privacy: new WorkspacePrivacy(),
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
		privacy: new WorkspacePrivacy(),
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

const chat = (
	over: {
		stream?: boolean;
		onEvent?: EmitEvent;
		abortSignal?: AbortSignal;
	} = {},
) =>
	runAgent({
		profile: "understanding",
		zone: "blind",
		instructions: "x",
		prompt: "x",
		tools: {},
		maxSteps: 1,
		...over,
	});

const THINKING_FIELDS = [
	"reasoning_effort",
	"chat_template_kwargs",
	"enable_thinking",
	"thinking",
] as const;

test("思考开关每档只发一种写法，多步对话与结构化抽取的请求体一致；没设开关时一个字段都不加", async () => {
	const sent = async (env: Record<string, string>) =>
		withEnv(env, async () => {
			const requests = replaying([
				{ text: "好" },
				{ calls: [["draft", '{"n":3}']] },
			]);
			await chat();
			await draft();
			const [agent, structured] = requests.map((request) =>
				Object.fromEntries(
					THINKING_FIELDS.filter((key) => key in request).map((key) => [
						key,
						request[key],
					]),
				),
			);
			assert.deepEqual(structured, agent);
			return agent;
		});
	assert.deepEqual(await sent({}), {});
	assert.deepEqual(await sent({ LLM_THINKING_PARAM: "flags" }), {});
	for (const [param, off, on] of [
		["", { reasoning_effort: "none" }, { reasoning_effort: "medium" }],
		[
			"chat_template_kwargs",
			{ chat_template_kwargs: { enable_thinking: false, thinking: false } },
			{ chat_template_kwargs: { enable_thinking: true, thinking: true } },
		],
		[
			"flags",
			{ enable_thinking: false, thinking: { type: "disabled" } },
			{ enable_thinking: true, thinking: { type: "enabled" } },
		],
	] as const) {
		const LLM_THINKING_PARAM = param;
		assert.deepEqual(
			await sent({ LLM_ENABLE_THINKING: "false", LLM_THINKING_PARAM }),
			off,
		);
		assert.deepEqual(
			await sent({ LLM_ENABLE_THINKING: "true", LLM_THINKING_PARAM }),
			on,
		);
	}
});

describe("超时与中止", () => {
	const faults = () => {
		const seen: (string | null)[] = [];
		observeModelCalls((record) => seen.push(record.fault));
		return seen;
	};

	test("并进 signal 的时限到点算超时，有人叫停才算中止", async () => {
		const seen = faults();
		replaying([{ hang: true }]);
		const ask = (signal: AbortSignal) =>
			runStructured({
				profile: "assess",
				zone: "blind",
				instructions: "x",
				prompt: "x",
				tool: { name: "draft", description: "x", input: z.object({}) },
				accept: () => 1,
				abortSignal: AbortSignal.any([new AbortController().signal, signal]),
				failure: "x",
			});
		await assert.rejects(ask(AbortSignal.timeout(30)));
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 30);
		await assert.rejects(ask(stop.signal));
		assert.deepEqual(seen, ["timeout", "aborted"]);

		const expired = AbortSignal.abort(new DOMException("到点", "TimeoutError"));
		assert.equal(faultOf(new Error("别的说法"), expired), "timeout");
		assert.equal(
			faultOf(new Error("外层", { cause: expired.reason })),
			"timeout",
		);
	});

	test("助手的一次请求超时后照样重发，不会被整轮时限抢先掐断", async () => {
		Math.random = () => 0;
		const records: ModelCallRecord[] = [];
		observeModelCalls((record) => records.push(record));
		const requests = replaying([
			{ hang: true },
			{ calls: [["draft", '{"n":3}']] },
		]);
		await withEnv({ COPILOT_TIMEOUT_MS: "60" }, async () =>
			assert.equal(await draft(), 3),
		);
		assert.equal(requests.length, 2);
		assert.deepEqual(
			records.map(({ retries, fault }) => [retries, fault]),
			[[1, null]],
		);
	});

	test("核验容得下一次超时、一次重发和一次补缺", async () => {
		Math.random = () => 0;
		const answer = (verdict: string, score: number | null): Reply => ({
			delayMs: 180,
			stream: ({ messages }) => {
				const {
					segments: [{ n }],
				} = JSON.parse(String(messages.at(-1)?.content));
				return finishedStream(
					JSON.stringify({
						elements: [
							{ n, verdict, score, quote: null, reason: "独立负责巡检" },
						],
					}),
				);
			},
		});
		const requests = replaying([
			{ hang: true },
			answer("fit", 10),
			answer("fit", 90),
		]);
		const [result] = await withEnv({ LLM_ASSESS_TIMEOUT_MS: "300" }, () =>
			assessSegments({
				version: "deadline",
				criterion: "设备巡检",
				segments: [
					{
						personId: "synthetic",
						content: "runtime-deadline",
						text: "岗位：巡检",
						hasDescription: false,
					},
				],
			}),
		);
		assert.equal(result?.verdict, "fit");
		assert.equal(requests.length, 3);
	});

	test("流式回答中途到了总时限或被叫停都要报出来，半截话不当成答完", async () => {
		const seen = faults();
		const half = () => {
			globalThis.fetch = (async (_input: unknown, init?: RequestInit) =>
				new Response(
					new ReadableStream({
						start(controller) {
							const chunk = {
								id: "c",
								created: 0,
								model: "fake",
								choices: [
									{ index: 0, delta: { role: "assistant", content: "半截" } },
								],
							};
							controller.enqueue(
								new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`),
							);
							init?.signal?.addEventListener("abort", () =>
								controller.error(init.signal?.reason),
							);
						},
					}),
					{ headers: { "content-type": "text/event-stream" } },
				)) as typeof fetch;
		};
		const events: string[] = [];
		const onEvent = (event: { type: string; fault?: string }) => {
			if (event.type !== "step_start") events.push(event.fault ?? event.type);
		};
		half();
		await withEnv({ LLM_UNDERSTAND_TIMEOUT_MS: "60" }, () =>
			assert.rejects(chat({ stream: true, onEvent }), { name: "TimeoutError" }),
		);
		half();
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 60);
		await assert.rejects(
			chat({ stream: true, onEvent, abortSignal: stop.signal }),
			{ name: "AbortError" },
		);
		assert.deepEqual(seen, ["timeout", "aborted"]);
		assert.deepEqual(events, [
			"text_delta",
			"timeout",
			"text_delta",
			"aborted",
		]);
	});
});

describe("体检用的实测", () => {
	test("走正式调用的同一条路径：同样的思考开关，只问一次、不重发，输出有上限", async () => {
		const requests = replaying([
			{ calls: [["confirm", '{"answer":18}']], reasoningTokens: 0 },
		]);
		const { latencyMs, ...facts } = await withEnv(
			{ LLM_ENABLE_THINKING: "false" },
			() => probeModel("understanding"),
		);
		assert.ok(latencyMs >= 0);
		assert.deepEqual(facts, {
			fault: null,
			refusal: null,
			reasoningTokens: 0,
			reasoned: false,
		});
		assert.equal(requests.length, 1);
		assert.equal(requests[0]?.reasoning_effort, "none");
		assert.equal(requests[0]?.tool_choice, "required");
		assert.equal(requests[0]?.max_tokens, 1_024);
	});

	test("经历核验单次请求使用流式结构化输出，校验两个不同编号并沿用体检预算", async () => {
		const first = {
				n: 371,
				verdict: "fit",
				score: 90,
				quote: null,
				reason: "负责巡检",
			},
			second = {
				n: 824,
				verdict: "unfit",
				score: null,
				quote: null,
				reason: "从事文案编辑",
			};
		for (const [elements, expected] of [
			[[second, first], null],
			[[first, first], "unanswered"],
			[[first], "unanswered"],
			[[first, { n: 824 }], "unanswered"],
		] as const) {
			const requests = replaying([
				{ stream: () => finishedStream(JSON.stringify({ elements })) },
			]);
			const facts = await probeModel("assess");
			assert.equal(facts.fault, expected);
			assert.equal(requests.length, 1);
			assert.equal(requests[0]?.stream, true);
			assert.equal(requests[0]?.response_format?.type, "json_schema");
			const schema =
				requests[0]?.response_format?.json_schema.schema.properties.elements
					.items;
			assert.ok(schema);
			assert.deepEqual(
				schema.required.toSorted(),
				Object.keys(schema.properties).sort(),
			);
			assert.equal(requests[0]?.max_tokens, 1024);
			assert.equal(requests[0]?.tool_choice, undefined);
		}
		replaying([{ stream: () => finishedStream('{"elements":[', "length") }]);
		assert.equal((await probeModel("assess")).fault, "truncated");
		const requests = replaying([{ status: 503, message: "Unavailable" }]);
		assert.equal((await probeModel("assess")).fault, "rejected");
		assert.equal(requests.length, 1);
	});

	test("思考没关掉、输出耗尽、只回正文、被拒绝和连不上各报各的", async () => {
		const probed = async (reply: Reply) => {
			const requests = replaying([reply]);
			const { latencyMs: _, ...facts } = await probeModel("extract");
			assert.equal(requests.length, 1, "一次都不重发");
			return facts;
		};
		const quiet = { refusal: null, reasoningTokens: null, reasoned: false };
		await withEnv(
			{ EXTRACT_BASE_URL: "http://extract.invalid/v1", EXTRACT_MODEL: "fake" },
			async () => {
				assert.deepEqual(
					await probed({
						calls: [["confirm", '{"answer":18}']],
						reasoningTokens: 812,
						reasoning: "先想想",
					}),
					{ ...quiet, fault: null, reasoningTokens: 812, reasoned: true },
				);
				assert.deepEqual(await probed({ text: "", finish: "length" }), {
					...quiet,
					fault: "truncated",
				});
				assert.deepEqual(await probed({ text: "好的" }), {
					...quiet,
					fault: "unanswered",
				});
				assert.deepEqual(
					await probed({ status: 503, message: "Unknown field" }),
					{ ...quiet, fault: "rejected", refusal: "HTTP 503，Unknown field" },
				);
				globalThis.fetch = (async () => {
					throw new TypeError("fetch failed");
				}) as unknown as typeof fetch;
				assert.equal((await probeModel("extract")).fault, "unreachable");
			},
		);
		await assert.rejects(probeModel("resume"), /模型端点未配置/);
	});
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
				reasoned: false,
				usage: {
					inputTokens: 200,
					outputTokens: 20,
					cachedTokens: 80,
					reasoningTokens: null,
				},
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
			privacy: new WorkspacePrivacy(),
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
			reasoningTokens: null,
		});
	});

	test("思考用量逐步累加：端点报 0 就记 0，没报的保持 null；答复里有思考内容单独记下", async () => {
		const records = observed();
		const answer = { calls: [["draft", '{"n":3}']] as [string, string][] };
		replaying([
			{ calls: [["draft", '{"n":0}']], reasoningTokens: 30 },
			{ ...answer, reasoningTokens: 12 },
		]);
		await draft();
		replaying([{ ...answer, reasoningTokens: 0 }]);
		await draft();
		replaying([{ ...answer, reasoning: "先想想" }]);
		await draft();
		assert.deepEqual(
			records.map(({ usage, reasoned }) => [usage.reasoningTokens, reasoned]),
			[
				[42, false],
				[0, false],
				[null, true],
			],
		);
	});

	test("生产日志一次调用一行 JSON，只有计数与枚举", async () => {
		const { mock: logged } = mock.method(console, "info", () => {});
		try {
			observeModelCalls(logModelCall);
			replaying([{ calls: [["draft", '{"n":3}']], reasoningTokens: 5 }]);
			await draft();
			assert.equal(logged.callCount(), 1);
			const [line, ...rest] = logged.calls[0]?.arguments ?? [];
			assert.deepEqual(rest, []);
			assert.doesNotMatch(line, /\n|给个数|给一个正数/);
			const { latencyMs, ...record } = JSON.parse(line);
			assert.ok(latencyMs >= 0);
			assert.deepEqual(record, {
				event: "model_call",
				operation: "structured",
				profile: "copilot",
				zone: "workspace",
				model: "fake",
				steps: 1,
				retries: 0,
				repaired: false,
				reasoned: false,
				usage: {
					inputTokens: 100,
					outputTokens: 10,
					cachedTokens: 40,
					reasoningTokens: 5,
				},
				fault: null,
			});
		} finally {
			logged.restore();
		}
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

test("响应头之后正文超时，合批补一次缺项，保留已经交付的结论", async () => {
	const answer = (n: number) => ({
		n,
		reason: "负责巡检",
		verdict: "fit",
		score: 90,
		quote: null,
	});
	const read = (request: Request): { n: number; text: string }[] =>
		JSON.parse(String(request.messages.at(-1)?.content)).segments;
	const requests = replaying([
		{
			stream: (request, signal) =>
				new Response(
					new ReadableStream({
						start(controller) {
							const item = answer(read(request)[0]?.n ?? 0);
							controller.enqueue(
								new TextEncoder().encode(
									textFrame(`{"elements":[${JSON.stringify(item)},{`),
								),
							);
							signal.addEventListener(
								"abort",
								() => controller.error(signal.reason),
								{ once: true },
							);
						},
					}),
					eventHeaders,
				),
		},
		{
			stream: (request) =>
				finishedStream(
					JSON.stringify({ elements: read(request).map(({ n }) => answer(n)) }),
				),
		},
	]);
	const result = await withEnv({ LLM_ASSESS_TIMEOUT_MS: "200" }, () =>
		assessSegments({
			version: "partial-timeout",
			criterion: "巡检",
			segments: ["甲", "乙", "丙"].map((text) => ({
				personId: text,
				content: text,
				text,
				hasDescription: false,
			})),
		}),
	);
	assert.deepEqual(
		requests.map((r) => read(r).map((s) => s.text)),
		[
			["甲", "乙", "丙"],
			["乙", "丙"],
		],
	);
	assert.deepEqual(
		result.map((r) => r?.score),
		[90, 90, 90],
	);
});
