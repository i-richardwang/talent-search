import "@tanstack/react-start/server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
	generateText,
	isStepCount,
	type PrepareStepFunction,
	type ToolSet,
	tool,
} from "ai";
import type { z } from "zod";
import { endpointPolicy, positiveInt, thinkingSwitch } from "./endpoint";

const BASE_URL = process.env.EXTRACT_BASE_URL?.trim();
const API_KEY = process.env.EXTRACT_API_KEY;

/**
 * 推理模型的思考开关。设了才随请求发出；不设就尊重端点默认值，标准 OpenAI 端点不会收到
 * 它不认的字段。开关没有统一写法，两种都发：`enable_thinking`（SiliconFlow 一类网关）和
 * `thinking.type`（DeepSeek 一类）。只发其中一种时，不认它的端点会照默认带着思考作答。
 */
const ENABLE_THINKING = process.env.EXTRACT_ENABLE_THINKING?.trim();

const TIMEOUT_MS = positiveInt(process.env.EXTRACT_TIMEOUT_MS, 180_000);
/**
 * 瞬时故障最多重试几次，全部尝试共用这一段的 TIMEOUT_MS 总时限。
 */
const RETRIES = 4;

/**
 * 抽取端点是否完整配置。缺少地址或模型名时，解析报告并跳过抽取与对齐，
 * 自述使用原文检索；整理是否运行由 reviewConfigured 单独判断。
 */
export function chatConfigured(): boolean {
	return Boolean(BASE_URL && process.env.EXTRACT_MODEL?.trim());
}

/** 整理模型是否完整配置；它可以单独使用 REVIEW_MODEL，不要求同时开启抽取。 */
export function reviewConfigured(): boolean {
	return Boolean(BASE_URL && reviewModel());
}

export function extractModel(): string {
	return process.env.EXTRACT_MODEL?.trim() ?? "";
}

/** 序列对齐用的模型；不设就用抽取模型。 */
export function alignModel(): string {
	return process.env.ALIGN_MODEL?.trim() || extractModel();
}

/**
 * 词表整理使用抽取端点；未指定整理模型时使用抽取模型。
 */
export function reviewModel(): string {
	return process.env.REVIEW_MODEL?.trim() || extractModel();
}

function touchEndpoint() {
	const dedicated = process.env.TOUCH_BASE_URL?.trim();
	return {
		baseURL: dedicated || process.env.LLM_BASE_URL,
		apiKey: dedicated ? process.env.TOUCH_API_KEY : process.env.LLM_API_KEY,
		thinking:
			process.env.TOUCH_ENABLE_THINKING?.trim() ||
			(dedicated ? undefined : process.env.LLM_ENABLE_THINKING?.trim()),
		model: process.env.TOUCH_MODEL?.trim() || process.env.LLM_MODEL,
	};
}
export function touchAssistConfigured() {
	const { baseURL, model } = touchEndpoint();
	return Boolean(baseURL && model);
}
export async function touchCompletion(
	instructions: string,
	prompt: string,
	inputSchema: z.ZodObject,
) {
	const { baseURL, model, apiKey, thinking } = touchEndpoint();
	if (!baseURL || !model) throw new Error("联系草稿端点未配置");
	const timeout = positiveInt(process.env.TOUCH_TIMEOUT_MS, 30_000);
	const provider = createOpenAICompatible({
		name: "talent-touch",
		baseURL,
		apiKey,
		fetch: endpointPolicy({ timeoutMs: timeout, retries: 1 }),
		...thinkingSwitch(thinking),
	});
	const { toolCalls, text } = await generateText({
		model: provider(model),
		instructions,
		prompt,
		tools: { draft: tool({ description: "提交联系草稿", inputSchema }) },
		toolChoice: "auto",
		temperature: 0,
		maxRetries: 0,
		timeout,
	});
	if (toolCalls.length === 1 && toolCalls[0]?.toolName === "draft")
		return toolCalls[0].input;
	if (toolCalls.length) throw new Error("草稿提交次数无效");
	// 兼容只返回文字的端点，接受被代码块或说明文字包围的单个 JSON 对象。
	const start = text.indexOf("{"),
		end = text.lastIndexOf("}");
	if (start < 0 || end < start) throw new Error("回答缺少草稿");
	return JSON.parse(text.slice(start, end + 1)) as unknown;
}
type ChatEndpoint = "extract" | "align" | "resume";

function settings(endpoint: ChatEndpoint) {
	if (endpoint === "resume")
		return {
			baseURL: process.env.RESUME_BASE_URL?.trim(),
			apiKey: process.env.RESUME_API_KEY,
		};
	const alignURL = process.env.ALIGN_BASE_URL?.trim();
	if (endpoint === "align" && alignURL)
		return { baseURL: alignURL, apiKey: process.env.ALIGN_API_KEY };
	return { baseURL: BASE_URL, apiKey: API_KEY };
}

function getModel(model: string, endpoint: ChatEndpoint) {
	const { baseURL, apiKey } = settings(endpoint);
	if (!baseURL || !model)
		throw new Error(
			"聊天端点未配置：需要调用所需的地址与模型（见 .env.example）",
		);
	return createOpenAICompatible({
		name: "talent-chat",
		baseURL,
		...(apiKey && { apiKey }),
		// 每一次请求各自超时、各自重试（见 `endpoint.ts`）
		fetch: endpointPolicy({ timeoutMs: TIMEOUT_MS, retries: RETRIES }),
		...(endpoint === "resume" ? {} : thinkingSwitch(ENABLE_THINKING)),
	})(model);
}

/** 端点负责工具调用和请求预算，任务的提示词与完成条件由调用方提供。 */
export async function processWithTools(agent: {
	endpoint: ChatEndpoint;
	model: string;
	tools: ToolSet;
	instructions: string;
	prompt: string;
	done: () => boolean;
	maxSteps: number;
	prepareStep?: PrepareStepFunction<ToolSet>;
}) {
	await generateText({
		model: getModel(agent.model, agent.endpoint),
		tools: agent.tools,
		instructions: agent.instructions,
		prompt: agent.prompt,
		temperature: 0,
		maxRetries: 0,
		timeout: TIMEOUT_MS,
		toolChoice: "required",
		toolCallConcurrency: 1,
		prepareStep: agent.prepareStep,
		stopWhen: [agent.done, isStepCount(agent.maxSteps)],
	});
}
