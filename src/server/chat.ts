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

const ENABLE_THINKING = process.env.EXTRACT_ENABLE_THINKING?.trim();

const TIMEOUT_MS = positiveInt(process.env.EXTRACT_TIMEOUT_MS, 180_000);
const RETRIES = 4;

export function chatConfigured(): boolean {
	return Boolean(BASE_URL && process.env.EXTRACT_MODEL?.trim());
}

export function reviewConfigured(): boolean {
	return Boolean(BASE_URL && reviewModel());
}

export function extractModel(): string {
	return process.env.EXTRACT_MODEL?.trim() ?? "";
}

export function alignModel(): string {
	return process.env.ALIGN_MODEL?.trim() || extractModel();
}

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
	const { toolCalls } = await generateText({
		model: provider(model),
		instructions,
		prompt,
		tools: { draft: tool({ description: "提交联系草稿", inputSchema }) },
		toolChoice: "required",
		temperature: 0,
		maxRetries: 0,
		timeout,
	});
	const [draft] = toolCalls;
	if (toolCalls.length !== 1 || draft?.toolName !== "draft" || draft.dynamic)
		throw new Error("需要提交一份联系草稿");
	return draft.input;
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
		fetch: endpointPolicy({ timeoutMs: TIMEOUT_MS, retries: RETRIES }),
		...(endpoint === "resume" ? {} : thinkingSwitch(ENABLE_THINKING)),
	})(model);
}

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
