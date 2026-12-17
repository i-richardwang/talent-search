import "@tanstack/react-start/server-only";
import {
	type FinishReason,
	generateText,
	isStepCount,
	type ModelMessage,
	type PrepareStepFunction,
	type StopCondition,
	streamText,
	type ToolChoice,
	type ToolSet,
	tool,
} from "ai";
import type { z } from "zod";
import { type EndpointFault, endpointFault } from "./endpoint";
import { trailingBrackets, violation } from "./repair";
import {
	type ChatProfile,
	type Endpoint,
	languageModel,
	type ZoneOf,
} from "./router";

export type AgentFault = EndpointFault | "unanswered" | "aborted" | "invalid";

export type AgentEvent =
	| { type: "step_start"; step: number }
	| { type: "tool_start"; tool: string; callId: string }
	| { type: "tool_end"; tool: string; callId: string; ok: boolean }
	| { type: "artifact"; kind: string; payload: unknown }
	| { type: "text_delta"; text: string }
	| { type: "done"; text: string }
	| { type: "error"; message: string; fault: AgentFault };

export type EmitEvent = (event: AgentEvent) => void | Promise<void>;

const FAULT_MESSAGE: Record<AgentFault, string> = {
	unreachable: "暂时连不上服务，请稍后再试",
	rejected: "服务拒绝了这次请求，请稍后再试",
	unanswered: "没有得到有效的回答，请换个说法再试",
	aborted: "已停止",
	invalid: "没有得到有效的回答，请稍后再试",
};

export function faultOf(error: unknown, signal?: AbortSignal): AgentFault {
	if (signal?.aborted) return "aborted";
	return endpointFault(error) ?? "invalid";
}

export function faultMessage(fault: AgentFault): string {
	return FAULT_MESSAGE[fault];
}

type Conversation =
	| { prompt: string; messages?: never }
	| { prompt?: never; messages: ModelMessage[] };

type BaseSpec<P extends ChatProfile> = {
	/** 模型档位与它所属的信任区；两者在类型与运行期都必须一致。 */
	profile: P;
	zone: ZoneOf<P>;
	instructions: string;
	abortSignal?: AbortSignal;
};

export type AgentSpec<
	P extends ChatProfile,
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
		/** 流式输出正文（text_delta）；否则只在结束时给出完整正文。 */
		stream?: boolean;
		onEvent?: EmitEvent;
	};

export type AgentOutcome = {
	text: string;
	finishReason: FinishReason;
	/** 末步只回了正文、没按要求调用工具。 */
	violated: boolean;
};

type Timeout = number | { stepMs: number; totalMs: number } | undefined;

function timeoutOf(endpoint: Endpoint): Timeout {
	switch (endpoint.budget) {
		case "request":
			return undefined;
		case "total":
			return endpoint.timeoutMs;
		case "stepped":
			return { stepMs: endpoint.timeoutMs, totalMs: endpoint.timeoutMs * 3 };
	}
}

type StreamPart =
	| { type: "start-step" }
	| { type: "text-delta"; text: string }
	| { type: "finish"; finishReason: FinishReason }
	| { type: "error"; error: unknown }
	| { type: string };

/**
 * 统一的多步工具循环：按档位取模型并核对信任区，自动修复末尾多余括号的工具参数，
 * 传递中止信号，并把步骤、工具起止与正文以 AgentEvent 报给调用方。
 * 末步只回正文违反 toolChoice 时不抛错，以 violated 交还调用方按终态判断。
 */
export async function runAgent<P extends ChatProfile, TOOLS extends ToolSet>(
	spec: AgentSpec<P, TOOLS>,
): Promise<AgentOutcome> {
	const { model, endpoint } = languageModel(spec.profile, spec.zone);
	const emit = spec.onEvent ?? (() => {});
	const settings = {
		model,
		instructions: spec.instructions,
		...(spec.messages ? { messages: spec.messages } : { prompt: spec.prompt }),
		tools: spec.tools,
		toolChoice: spec.toolChoice,
		repairToolCall: trailingBrackets,
		toolCallConcurrency: spec.toolCallConcurrency ?? 1,
		prepareStep: spec.prepareStep,
		stopWhen: [
			isStepCount(spec.maxSteps),
			...(spec.done ? [spec.done] : []),
			...(spec.stopWhen ?? []),
		],
		abortSignal: spec.abortSignal,
		temperature: 0,
		maxRetries: 0,
		maxOutputTokens: endpoint.maxOutputTokens,
		timeout: timeoutOf(endpoint),
		onStepStart: ({ stepNumber }: { stepNumber: number }) =>
			emit({ type: "step_start", step: stepNumber }),
		onToolExecutionStart: ({ toolCall }: { toolCall: ToolCallRef }) =>
			emit({
				type: "tool_start",
				tool: toolCall.toolName,
				callId: toolCall.toolCallId,
			}),
		onToolExecutionEnd: ({
			toolCall,
			toolOutput,
		}: {
			toolCall: ToolCallRef;
			toolOutput: { type: string };
		}) =>
			emit({
				type: "tool_end",
				tool: toolCall.toolName,
				callId: toolCall.toolCallId,
				ok: toolOutput.type === "tool-result",
			}),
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
		await emit({ type: "done", text: outcome.text });
		return outcome;
	} catch (error) {
		const fault = faultOf(error, spec.abortSignal);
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

/** 结构化抽取的拒收理由：确定性校验不通过时返回它，模型会按 attempts 重试。 */
export class Rejected {
	constructor(readonly reason: string) {}
}

export type StructuredSpec<
	P extends ChatProfile,
	S extends z.ZodType,
	T,
> = BaseSpec<P> & {
	prompt: string;
	tool: { name: string; description: string; input: S };
	/** 确定性校验：返回结论，或以 Rejected 给出一句拒收理由。 */
	accept: (value: z.output<S>) => T | Rejected;
	/** 强制方式：named 点名唯一的提交工具（默认）；required 只要求调用工具，兼容不支持点名的网关。 */
	force?: "named" | "required";
	/** 总尝试次数，默认 1。 */
	attempts?: number;
	/** 重试时把上一份回答与拒收理由交还模型自我修正；否则原样重问。 */
	selfCorrect?: boolean;
	/** 进程级并发闸门。 */
	gate?: <R>(work: () => Promise<R>) => Promise<R>;
	/** 用尽尝试后的报错。 */
	failure: string;
};

/**
 * 单工具结构化抽取：强制调用唯一的提交工具，按 schema 与确定性校验收下答案，
 * 违反约定（多次提交、只回正文、校验不过）按 attempts 重试，用尽后抛出 failure。
 */
export function runStructured<P extends ChatProfile, S extends z.ZodType, T>(
	spec: StructuredSpec<P, S, T>,
): Promise<T> {
	const work = async () => {
		const { model, endpoint } = languageModel(spec.profile, spec.zone);
		const { name, description, input } = spec.tool;
		const tools = { [name]: tool({ description, inputSchema: input }) };
		const attempts = Math.max(1, spec.attempts ?? 1);
		let messages: ModelMessage[] | undefined;
		for (let attempt = 0; attempt < attempts; attempt++) {
			spec.abortSignal?.throwIfAborted();
			let reason = "需要一次且仅一次调用提交工具";
			let answered: { toolCallId: string; input: unknown } | undefined;
			try {
				const { toolCalls } = await generateText({
					model,
					instructions: spec.instructions,
					...(messages ? { messages } : { prompt: spec.prompt }),
					tools,
					toolChoice:
						spec.force === "required"
							? "required"
							: { type: "tool", toolName: name },
					repairToolCall: trailingBrackets,
					abortSignal: spec.abortSignal,
					temperature: 0,
					maxRetries: 0,
					maxOutputTokens: endpoint.maxOutputTokens,
					timeout: timeoutOf(endpoint),
				});
				const [call] = toolCalls;
				if (toolCalls.length === 1 && call?.toolName === name) {
					answered = call;
					const parsed = input.safeParse(call.input);
					if (parsed.success) {
						const verdict = spec.accept(parsed.data);
						if (!(verdict instanceof Rejected)) return verdict;
						reason = verdict.reason;
					} else reason = parsed.error.issues.map((i) => i.message).join("；");
				}
			} catch (error) {
				if (!violation(error)) throw error;
			}
			messages =
				spec.selfCorrect && answered
					? correction(spec.prompt, name, answered, reason)
					: undefined;
		}
		throw new Error(spec.failure);
	};
	return spec.gate ? spec.gate(work) : work();
}

function correction(
	prompt: string,
	toolName: string,
	call: { toolCallId: string; input: unknown },
	reason: string,
): ModelMessage[] {
	return [
		{ role: "user", content: prompt },
		{
			role: "assistant",
			content: [
				{
					type: "tool-call",
					toolCallId: call.toolCallId,
					toolName,
					input: call.input,
				},
			],
		},
		{
			role: "tool",
			content: [
				{
					type: "tool-result",
					toolCallId: call.toolCallId,
					toolName,
					output: {
						type: "json",
						value: { accepted: false, error: `${reason}，请修正后重新提交` },
					},
				},
			],
		},
	];
}
