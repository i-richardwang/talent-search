import "@tanstack/react-start/server-only";
import {
	type FinishReason,
	generateText,
	isStepCount,
	jsonSchema,
	type LanguageModelUsage,
	type ModelMessage,
	NoObjectGeneratedError,
	Output,
	type PrepareStepFunction,
	type StopCondition,
	streamText,
	type ToolCallRepairFunction,
	type ToolChoice,
	type ToolSet,
	TypeValidationError,
	tool,
	type UserContent,
	zodSchema,
} from "ai";
import type { z } from "zod";
import { type EndpointFault, endpointFault } from "./endpoint";
import { trailingBrackets, violation } from "./repair";
import {
	type CallLimits,
	type Endpoint,
	languageModel,
	type ModelProfile,
	type ZoneOf,
} from "./router";
import { type ModelCallRecord, reportModelCall } from "./telemetry";
import type { WorkspacePrivacy } from "./workspace-privacy";

export type AgentFault = EndpointFault | "unanswered" | "aborted" | "invalid";

export type AgentEvent =
	| { type: "step_start"; step: number }
	| { type: "tool_start"; tool: string; callId: string }
	| { type: "tool_end"; tool: string; callId: string; ok: boolean }
	| { type: "text_delta"; text: string }
	| { type: "done"; text: string }
	| { type: "error"; message: string; fault: AgentFault };

export type EmitEvent = (event: AgentEvent) => void | Promise<void>;

const FAULT_MESSAGE: Record<AgentFault, string> = {
	unreachable: "暂时连不上服务，请稍后再试",
	timeout: "等待回复超时，请稍后再试",
	rejected: "服务拒绝了这次请求，请稍后再试",
	unanswered: "没有得到有效的回答，请换个说法再试",
	aborted: "已停止",
	invalid: "没有得到有效的回答，请稍后再试",
};

/** 调用方常把自己的时限并进 signal：先认超时，剩下的中止才是有人叫停。 */
export function faultOf(error: unknown, signal?: AbortSignal): AgentFault {
	const fault = endpointFault(error);
	if (fault === "timeout" || endpointFault(signal?.reason) === "timeout")
		return "timeout";
	if (signal?.aborted) return "aborted";
	return fault ?? "invalid";
}

export function faultMessage(fault: AgentFault): string {
	return FAULT_MESSAGE[fault];
}

type Conversation =
	| { prompt: string; messages?: never }
	| { prompt?: never; messages: ModelMessage[] };

type BaseSpec<P extends ModelProfile> = ("copilot" extends P
	? { privacy: WorkspacePrivacy }
	: { privacy?: never }) & {
	/** 模型档位与它所属的信任区；两者在类型与运行期都必须一致。 */
	profile: P;
	zone: ZoneOf<P>;
	instructions: string;
	abortSignal?: AbortSignal;
	limits?: CallLimits;
	/** 这次调用的度量，与全局观察者收到的是同一份。 */
	onMeasured?: (record: ModelCallRecord<AgentFault>) => void;
};

export type AgentSpec<
	P extends ModelProfile,
	TOOLS extends ToolSet,
> = BaseSpec<P> &
	Conversation & {
		tools: TOOLS;
		maxSteps: number;
		/** 调用方的终态：满足即停；只回正文违反 toolChoice 时，由它判断已完成的工作是否有效。 */
		done?: () => boolean;
		stopWhen?: readonly StopCondition<NoInfer<TOOLS>>[];
		prepareStep?: PrepareStepFunction<NoInfer<TOOLS>>;
		toolChoice?: ToolChoice<NoInfer<TOOLS>>;
		/** 同一步内工具的并发上限；有状态的工具须设为 1。默认 1。 */
		toolCallConcurrency?: number;
		stream?: boolean;
		onEvent?: EmitEvent;
	};

export type AgentOutcome = {
	text: string;
	finishReason: FinishReason;
	/** 末步只回了正文、没按要求调用工具。 */
	violated: boolean;
};

/** 整次对话的总时限；单次请求的超时与重发由 endpointPolicy 管，这里不再另设，免得抢在重发之前掐断。 */
function totalTimeout(endpoint: Endpoint): number | undefined {
	return endpoint.budget === "total" ? endpoint.timeoutMs : endpoint.totalMs;
}

/** SDK 把没回报的思考用量也补成 0；从端点的原始用量里取，才分得清没回报与没思考。 */
function reasoningTokensOf({ raw }: LanguageModelUsage): number | undefined {
	const details = raw?.completion_tokens_details;
	if (typeof details !== "object" || details === null) return;
	if (!("reasoning_tokens" in details)) return;
	const { reasoning_tokens: tokens } = details;
	return typeof tokens === "number" ? tokens : undefined;
}

type Reply = {
	usage: LanguageModelUsage;
	content: readonly { type: string }[];
};

/** 量一次调用：从开始到 report 为止的步数、重发、用量与耗时。端点没有回报用量时保持 null。 */
function meter(
	operation: ModelCallRecord["operation"],
	onMeasured?: (record: ModelCallRecord<AgentFault>) => void,
) {
	const started = performance.now();
	const tally = { steps: 0, retries: 0, repaired: false, reasoned: false };
	const usage: ModelCallRecord["usage"] = {
		inputTokens: null,
		outputTokens: null,
		cachedTokens: null,
		reasoningTokens: null,
	};
	const add = (key: keyof typeof usage, tokens: number | undefined) => {
		if (tokens !== undefined) usage[key] = (usage[key] ?? 0) + tokens;
	};
	const repair: ToolCallRepairFunction<ToolSet> = async (options) => {
		const fixed = await trailingBrackets(options);
		if (fixed) tally.repaired = true;
		return fixed;
	};
	return {
		repair,
		onRetry: () => {
			tally.retries++;
		},
		onReply: ({ usage: spent, content }: Reply) => {
			tally.steps++;
			if (content.some((part) => part.type === "reasoning"))
				tally.reasoned = true;
			add("inputTokens", spent.inputTokens);
			add("outputTokens", spent.outputTokens);
			add("cachedTokens", spent.inputTokenDetails.cacheReadTokens);
			add("reasoningTokens", reasoningTokensOf(spent));
		},
		report: (
			{ profile, zone }: Endpoint,
			model: string,
			fault: AgentFault | null,
		) => {
			const record = {
				operation,
				profile,
				zone,
				model,
				...tally,
				latencyMs: Math.round(performance.now() - started),
				usage,
				fault,
			};
			reportModelCall(record);
			onMeasured?.(record);
		},
	};
}

type StreamPart =
	| { type: "start-step" }
	| { type: "text-delta"; text: string }
	| { type: "finish"; finishReason: FinishReason }
	| { type: "error"; error: unknown }
	| { type: string };

function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		work.catch(() => {});
		return Promise.reject(signal.reason ?? new Error("aborted"));
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => {
			work.catch(() => {});
			reject(signal.reason ?? new Error("aborted"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		work.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener("abort", onAbort);
				reject(error);
			},
		);
	});
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
	return (
		value !== null && typeof value === "object" && Symbol.asyncIterator in value
	);
}

/**
 * SDK 会把工具抛出的异常原文当作这次调用的结果发给下一步的模型，里面可能带着 SQL 与人员编号。
 * 记下第一个异常并停掉整次对话，同时打断仍在等待的并行工具，由 runAgent 原样抛给调用方；
 * 保留 AsyncIterable 工具契约；该让模型知道的失败由工具自己写进结果。
 */
function haltingOnFailure<TOOLS extends ToolSet>(
	tools: TOOLS,
	signal?: AbortSignal,
) {
	const stop = new AbortController();
	const combined = AbortSignal.any(
		signal ? [signal, stop.signal] : [stop.signal],
	);
	let failure: { error: unknown } | undefined;
	let aborted: { reason: unknown } | undefined;
	const fail = (error: unknown) => {
		failure ??= { error };
		if (!stop.signal.aborted) stop.abort(error);
	};
	const noteAbort = (toolSignal: AbortSignal) => {
		if (toolSignal.aborted && !stop.signal.aborted)
			aborted ??= { reason: toolSignal.reason ?? new Error("aborted") };
	};
	const guarded = Object.entries(tools).map(([name, one]) => {
		const run = one.execute;
		if (!run) return [name, one];
		const execute: typeof run = (input, options) => {
			const toolSignal = options.abortSignal
				? AbortSignal.any([options.abortSignal, stop.signal])
				: combined;
			let out: ReturnType<typeof run>;
			try {
				out = run(input, { ...options, abortSignal: toolSignal });
			} catch (error) {
				if (toolSignal.aborted) noteAbort(toolSignal);
				else fail(error);
				throw error;
			}
			if (isAsyncIterable(out)) {
				const source = out;
				return (async function* () {
					let iterator: AsyncIterator<unknown> | undefined;
					try {
						iterator = source[Symbol.asyncIterator]();
						while (true) {
							const step = await raceAbort(iterator.next(), toolSignal);
							if (step.done) return;
							yield step.value;
						}
					} catch (error) {
						if (toolSignal.aborted) {
							noteAbort(toolSignal);
							iterator?.return?.().catch(() => {});
						} else fail(error);
						throw error;
					}
				})() as ReturnType<typeof run>;
			}
			const pending = Promise.resolve(out).catch((error) => {
				if (toolSignal.aborted) noteAbort(toolSignal);
				else fail(error);
				throw error;
			});
			return raceAbort(pending, toolSignal).catch((error) => {
				noteAbort(toolSignal);
				throw error;
			}) as ReturnType<typeof run>;
		};
		return [name, { ...one, execute }];
	});
	return {
		tools: Object.fromEntries(guarded) as TOOLS,
		signal: combined,
		failure: () => failure,
		aborted: () => aborted,
	};
}

/** 多步工具循环：按档位取模型时核对信任区；末步只回正文违反 toolChoice 时不抛错，以 violated 交还调用方。 */
export async function runAgent<P extends ModelProfile, TOOLS extends ToolSet>(
	spec: AgentSpec<P, TOOLS>,
): Promise<AgentOutcome> {
	const metered = meter("agent", spec.onMeasured);
	const { model, endpoint, modelId } = languageModel(spec.profile, spec.zone, {
		onRetry: metered.onRetry,
		limits: spec.limits,
	});
	let ended = false;
	const emit: EmitEvent = (event) => {
		if (ended) return;
		if (event.type === "done" || event.type === "error") ended = true;
		return spec.onEvent?.(event);
	};
	const guarded = haltingOnFailure(spec.tools, spec.abortSignal);
	const stopped = () =>
		Boolean(
			guarded.failure() || guarded.aborted() || spec.abortSignal?.aborted,
		);
	const prepareStep: PrepareStepFunction<TOOLS> | undefined =
		spec.zone === "workspace"
			? async (step) => {
					const privacy = spec.privacy;
					if (!privacy) throw new Error("缺少工作台隐私保护");
					const prepared = await spec.prepareStep?.(step);
					return {
						...prepared,
						messages: await privacy.replay(prepared?.messages ?? step.messages),
					};
				}
			: spec.prepareStep;
	const settings = {
		model,
		instructions: spec.instructions,
		...(spec.messages ? { messages: spec.messages } : { prompt: spec.prompt }),
		tools: guarded.tools,
		toolChoice: spec.toolChoice,
		repairToolCall: metered.repair,
		toolCallConcurrency: spec.toolCallConcurrency ?? 1,
		prepareStep,
		stopWhen: [
			isStepCount(spec.maxSteps),
			...(spec.done ? [spec.done] : []),
			...(spec.stopWhen ?? []),
		],
		abortSignal: guarded.signal,
		temperature: endpoint.temperature,
		maxRetries: 0,
		maxOutputTokens: endpoint.maxOutputTokens,
		timeout: totalTimeout(endpoint),
		onLanguageModelCallEnd: metered.onReply,
		onStepStart: ({ stepNumber }: { stepNumber: number }) => {
			if (stopped()) return;
			return emit({ type: "step_start", step: stepNumber });
		},
		onToolExecutionStart: ({ toolCall }: { toolCall: ToolCallRef }) => {
			if (stopped()) return;
			return emit({
				type: "tool_start",
				tool: toolCall.toolName,
				callId: toolCall.toolCallId,
			});
		},
		onToolExecutionEnd: ({
			toolCall,
			toolOutput,
		}: {
			toolCall: ToolCallRef;
			toolOutput: { type: string };
		}) => {
			if (stopped()) return;
			return emit({
				type: "tool_end",
				tool: toolCall.toolName,
				callId: toolCall.toolCallId,
				ok: toolOutput.type === "tool-result",
			});
		},
	};
	try {
		let outcome: AgentOutcome;
		if (spec.stream) {
			let failure: { error: unknown } | undefined;
			const result = streamText({
				...settings,
				onError: ({ error }) => {
					failure ??= { error };
				},
				// 中止与总时限到点时流只是提前结束，不报错；不接住就会把半截回答当成答完。
				onAbort: ({ reason }) => {
					failure ??= { error: reason };
				},
			});
			const drained = await drain(
				result.fullStream as AsyncIterable<StreamPart>,
				emit,
			);
			const error = failure ?? drained.failure;
			outcome = error ? settled(error.error) : drained.outcome;
		} else {
			outcome = await generateText(settings).then(
				({ text, finishReason }) => ({ text, finishReason, violated: false }),
				settled,
			);
		}
		// 工具抛错、被叫停或到总时限的那一步恰好也是最后一步时，SDK 照常返回。
		const broken = guarded.failure();
		if (broken) throw broken.error;
		const halted = guarded.aborted();
		if (halted) throw halted.reason;
		if (spec.abortSignal?.aborted)
			throw spec.abortSignal.reason ?? new Error("aborted");
		metered.report(
			endpoint,
			modelId,
			outcome.violated && !spec.done?.() ? "unanswered" : null,
		);
		await emit({ type: "done", text: outcome.text });
		return outcome;
	} catch (caught) {
		const halted = guarded.aborted();
		const { error } =
			guarded.failure() ??
			(halted ? { error: halted.reason } : { error: caught });
		const fault = faultOf(error, spec.abortSignal);
		metered.report(endpoint, modelId, fault);
		await emit({ type: "error", message: faultMessage(fault), fault });
		throw error;
	}
}

type ToolCallRef = { toolName: string; toolCallId: string };

/** 违反 toolChoice 交还调用方判断，其余错误照常抛出。 */
function settled(error: unknown): AgentOutcome {
	const violated = violation(error);
	if (!violated) throw error;
	return { ...violated, violated: true };
}

/** 逐段转发正文；最终正文与非流式一致，只取最后一步。流内报错交回调用方统一判断。 */
async function drain(
	stream: AsyncIterable<StreamPart>,
	emit: EmitEvent,
): Promise<{ outcome: AgentOutcome; failure?: { error: unknown } }> {
	let text = "";
	let finishReason: FinishReason = "other";
	for await (const part of stream) {
		if (part.type === "start-step") text = "";
		else if (part.type === "text-delta" && "text" in part && part.text) {
			text += part.text;
			await emit({ type: "text_delta", text: part.text });
		} else if (part.type === "finish" && "finishReason" in part)
			finishReason = part.finishReason;
		else if (part.type === "error" && "error" in part)
			return {
				outcome: { text, finishReason, violated: false },
				failure: { error: part.error },
			};
	}
	return { outcome: { text, finishReason, violated: false } };
}

export class Rejected {
	constructor(readonly reason: string) {}
}

/** 模型答了、但几次都没交出合格的回答；与端点故障和中止区分开，调用方可以把它记成「未能作答」。 */
export class Unanswered extends Error {}

export class IncompleteStream extends Error {
	constructor(
		message: string,
		readonly reason: "length" | "content-filter" | "interrupted",
	) {
		super(message);
	}
}

/** 已交出的元素不回收。编号等跨元素约束由调用方按到达顺序检查。 */
export async function runStructuredStream<T>(
	spec: BaseSpec<"assess"> & {
		prompt: string;
		element: z.ZodType<T>;
		count: number;
		onElement: (item: T) => void;
		onInvalid?: (item: unknown) => void;
		failure: string;
	},
): Promise<void> {
	const metered = meter("structured", spec.onMeasured);
	const { model, endpoint, modelId } = languageModel(spec.profile, spec.zone, {
		onRetry: metered.onRetry,
		limits: spec.limits,
	});
	const stop = new AbortController();
	const signal = spec.abortSignal
		? AbortSignal.any([stop.signal, spec.abortSignal])
		: stop.signal;
	let started = false;
	try {
		signal.throwIfAborted();
		const result = streamText({
			model,
			instructions: spec.instructions,
			prompt: spec.prompt,
			output: Output.array({
				// SDK 会跳过校验失败的元素。把校验留在消费端，才能检查坏项的编号。
				element: jsonSchema<unknown>(await zodSchema(spec.element).jsonSchema),
				minItems: spec.count,
				maxItems: spec.count,
			}),
			abortSignal: signal,
			temperature: endpoint.temperature,
			maxRetries: 0,
			maxOutputTokens: endpoint.maxOutputTokens,
			timeout: totalTimeout(endpoint),
			onLanguageModelCallEnd: metered.onReply,
			onChunk: ({ chunk }) => {
				if (chunk.type === "text-delta" || chunk.type === "reasoning-delta")
					started = true;
			},
			onError: ({ error }) => stop.abort(error),
			onAbort: ({ reason }) => stop.abort(reason),
		});
		for await (const item of result.elementStream) {
			signal.throwIfAborted();
			const parsed = spec.element.safeParse(item);
			if (parsed.success) spec.onElement(parsed.data);
			else if (spec.onInvalid) spec.onInvalid(item);
			else throw new Unanswered(spec.failure);
		}
		signal.throwIfAborted();
		const reason = await result.finishReason;
		if (reason !== "stop")
			throw new IncompleteStream(
				spec.failure,
				reason === "length" || reason === "content-filter"
					? reason
					: "interrupted",
			);
		await result.output;
		metered.report(endpoint, modelId, null);
	} catch (caught) {
		const malformed =
			NoObjectGeneratedError.isInstance(caught) ||
			TypeValidationError.isInstance(caught);
		const error = signal.aborted
			? signal.reason
			: malformed
				? new Unanswered(spec.failure)
				: caught;
		const fault =
			error instanceof Unanswered
				? "unanswered"
				: faultOf(error, spec.abortSignal);
		const interrupted =
			started &&
			!(error instanceof IncompleteStream) &&
			(fault === "timeout" || fault === "unreachable" || fault === "invalid");
		// 消费方拒收元素时，结束迭代本身不会停止上游生成。
		stop.abort();
		metered.report(endpoint, modelId, fault);
		if (interrupted) throw new IncompleteStream(spec.failure, "interrupted");
		throw error;
	}
}

export type StructuredSpec<
	P extends ModelProfile,
	S extends z.ZodType,
	T,
> = BaseSpec<P> & {
	/** 文字，或带图片等内容块的一条 user 消息。 */
	prompt: UserContent;
	tool: { name: string; description: string; input: S };
	accept: (value: z.output<S>) => T | Rejected | Promise<T | Rejected>;
	/** required 兼容不支持按名强制工具调用的网关。 */
	force?: "named" | "required";
	/** 大于 1 时，没交出合格的回答就把原回答和不合格的原因一起交还模型重答。 */
	attempts?: number;
	/** 退回重答时原回答会再发出去一次；模型写进回答里的身份信息由它遮掉。 */
	redact?: (text: string) => string;
	failure: string;
};

type Answer =
	| { text: string }
	| { calls: { toolCallId: string; toolName: string; input: unknown }[] };

/** 单步结构化抽取：强制调用一次提交工具，经 accept 确定性核对后交回。 */
export async function runStructured<
	P extends ModelProfile,
	S extends z.ZodType,
	T,
>(spec: StructuredSpec<P, S, T>): Promise<T> {
	const metered = meter("structured", spec.onMeasured);
	const { model, endpoint, modelId } = languageModel(spec.profile, spec.zone, {
		onRetry: metered.onRetry,
		limits: spec.limits,
	});
	const { name, description, input } = spec.tool;
	const tools = { [name]: tool({ description, inputSchema: input }) };
	const attempts = Math.max(1, spec.attempts ?? 1);
	const asked: ModelMessage[] = [{ role: "user", content: spec.prompt }];
	if (spec.zone === "workspace" && !spec.privacy)
		throw new Error("缺少工作台隐私保护");

	const ask = async (messages: ModelMessage[]): Promise<Answer> => {
		try {
			const { toolCalls } = await generateText({
				model,
				instructions: spec.instructions,
				messages: spec.privacy
					? await spec.privacy.replay(messages, spec.redact)
					: messages,
				tools,
				toolChoice:
					spec.force === "required"
						? "required"
						: { type: "tool", toolName: name },
				repairToolCall: metered.repair,
				abortSignal: spec.abortSignal,
				temperature: endpoint.temperature,
				maxRetries: 0,
				maxOutputTokens: endpoint.maxOutputTokens,
				timeout: totalTimeout(endpoint),
				onLanguageModelCallEnd: metered.onReply,
			});
			return { calls: toolCalls };
		} catch (error) {
			const violated = violation(error);
			if (!violated) throw error;
			return { text: violated.text };
		}
	};
	const judge = async (answer: Answer): Promise<T | Rejected> => {
		const [call, ...rest] = "calls" in answer ? answer.calls : [];
		if (call?.toolName !== name || rest.length > 0)
			return new Rejected(`必须调用一次且仅调用一次 ${name}`);
		const parsed = input.safeParse(call.input);
		if (parsed.success) return spec.accept(parsed.data);
		return new Rejected(
			parsed.error.issues
				.map((i) => [i.path.join("."), i.message].filter(Boolean).join(" "))
				.join("；"),
		);
	};

	try {
		let messages = asked;
		for (let attempt = 0; attempt < attempts; attempt++) {
			spec.abortSignal?.throwIfAborted();
			const answer = await ask(messages);
			const verdict = await judge(answer);
			if (!(verdict instanceof Rejected)) {
				metered.report(endpoint, modelId, null);
				return verdict;
			}
			if (attempt + 1 === attempts) break;
			const feedback = correction(
				spec.redact ? scrubbed(answer, spec.redact) : answer,
				verdict.reason,
			);
			messages = [...asked, ...feedback];
		}
		throw new Unanswered(spec.failure);
	} catch (error) {
		metered.report(
			endpoint,
			modelId,
			error instanceof Unanswered
				? "unanswered"
				: faultOf(error, spec.abortSignal),
		);
		throw error;
	}
}

/** 逐个遮掉回答里的文字、数字身份号与字段名；结构不变，模型仍看得出是自己的哪一次回答。 */
function scrubbed(answer: Answer, redact: (text: string) => string): Answer {
	const scrub = (value: unknown): unknown => {
		if (typeof value === "string") return redact(value);
		if (typeof value === "number") {
			const text = String(value);
			const masked = redact(text);
			return masked === text ? value : masked;
		}
		if (Array.isArray(value)) return value.map(scrub);
		if (value === null || typeof value !== "object") return value;
		return Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [redact(key), scrub(inner)]),
		);
	};
	return "text" in answer
		? { text: redact(answer.text) }
		: {
				calls: answer.calls.map((call) => ({
					...call,
					input: scrub(call.input),
				})),
			};
}

/**
 * 把模型的原回答与不合格的原因接在提问之后。每个工具调用都要有对应的工具结果，否则端点拒收；
 * 只回正文的没有工具结果可接，用一条 user 消息说明。
 */
function correction(answer: Answer, reason: string): ModelMessage[] {
	const feedback = `${reason}，请修正后重新提交`;
	if ("text" in answer)
		return [
			...(answer.text.trim()
				? [{ role: "assistant" as const, content: answer.text }]
				: []),
			{ role: "user", content: feedback },
		];
	return [
		{
			role: "assistant",
			content: answer.calls.map(({ toolCallId, toolName, input }) => ({
				type: "tool-call",
				toolCallId,
				toolName,
				input,
			})),
		},
		{
			role: "tool",
			content: answer.calls.map(({ toolCallId, toolName }) => ({
				type: "tool-result",
				toolCallId,
				toolName,
				output: {
					type: "json",
					value: { accepted: false, error: feedback },
				},
			})),
		},
	];
}
