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

const envValue = (key: string) => process.env[key]?.trim() || undefined;

/** 按档位回退解析交互端点：密钥随命中地址的那一档，模型与思考开关只向上覆盖、不跨档借用更低档配置。 */
function tieredEndpoint(tiers: readonly string[], defaultTimeoutMs: number) {
	const hit = tiers.findIndex((t) => envValue(`${t}_BASE_URL`));
	const index = hit === -1 ? tiers.length - 1 : hit;
	const tier = tiers[index] ?? "LLM";
	const chain = tiers.slice(0, index + 1);
	const pick = (suffix: string) =>
		chain.map((t) => envValue(`${t}_${suffix}`)).find(Boolean);
	return {
		baseURL: envValue(`${tier}_BASE_URL`),
		apiKey: process.env[`${tier}_API_KEY`],
		thinking: pick("ENABLE_THINKING"),
		model: pick("MODEL"),
		timeoutMs: positiveInt(
			process.env[`${tiers[0]}_TIMEOUT_MS`],
			defaultTimeoutMs,
		),
	};
}

function touchEndpoint() {
	return tieredEndpoint(["TOUCH", "LLM"], 30_000);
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
	const { baseURL, model, apiKey, thinking, timeoutMs } = touchEndpoint();
	if (!baseURL || !model) throw new Error("联系草稿端点未配置");
	const provider = createOpenAICompatible({
		name: "talent-touch",
		baseURL,
		apiKey,
		fetch: endpointPolicy({ timeoutMs, retries: 1 }),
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
		timeout: timeoutMs,
	});
	const [draft] = toolCalls;
	if (toolCalls.length !== 1 || draft?.toolName !== "draft" || draft.dynamic)
		throw new Error("需要提交一份联系草稿");
	return draft.input;
}

export function copilotEndpoint() {
	return tieredEndpoint(["COPILOT", "TOUCH", "LLM"], 60_000);
}

export function copilotConfigured() {
	const { baseURL, model } = copilotEndpoint();
	return Boolean(baseURL && model);
}

export function copilotModel() {
	const { baseURL, apiKey, thinking, model, timeoutMs } = copilotEndpoint();
	if (!baseURL || !model) throw new Error("整理助手未配置");
	const provider = createOpenAICompatible({
		name: "talent-copilot",
		baseURL,
		apiKey,
		fetch: endpointPolicy({ timeoutMs, retries: 1 }),
		...thinkingSwitch(thinking),
	});
	return { model: provider(model), timeoutMs };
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
