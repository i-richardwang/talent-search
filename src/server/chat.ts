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

type Env = NodeJS.ProcessEnv;

const envValue = (env: Env, key: string) => env[key]?.trim() || undefined;
const RETRIES = 4;

function extractSettings(env: Env = process.env) {
	return {
		baseURL: envValue(env, "EXTRACT_BASE_URL"),
		apiKey: env.EXTRACT_API_KEY,
		thinking: envValue(env, "EXTRACT_ENABLE_THINKING"),
		timeoutMs: positiveInt(env.EXTRACT_TIMEOUT_MS, 180_000),
	};
}

// 以下判断默认读进程环境；部署体检传入待查的配置，与服务按同一套规则判定。

export function understandingConfigured(env: Env = process.env): boolean {
	return Boolean(envValue(env, "LLM_BASE_URL") && envValue(env, "LLM_MODEL"));
}

export function chatConfigured(env: Env = process.env): boolean {
	return Boolean(extractSettings(env).baseURL && extractModel(env));
}

export function reviewConfigured(env: Env = process.env): boolean {
	return Boolean(extractSettings(env).baseURL && reviewModel(env));
}

export function extractModel(env: Env = process.env): string {
	return env.EXTRACT_MODEL?.trim() ?? "";
}

export function alignModel(env: Env = process.env): string {
	return env.ALIGN_MODEL?.trim() || extractModel(env);
}

export function reviewModel(env: Env = process.env): string {
	return env.REVIEW_MODEL?.trim() || extractModel(env);
}

export function resumeModel(env: Env = process.env): string {
	return env.RESUME_MODEL?.trim() ?? "";
}

export function resumeConfigured(env: Env = process.env): boolean {
	return Boolean(envValue(env, "RESUME_BASE_URL") && resumeModel(env));
}

/** 按档位回退解析交互端点：密钥随命中地址的那一档，模型与思考开关只向上覆盖、不跨档借用更低档配置。 */
function tieredEndpoint(
	tiers: readonly string[],
	defaultTimeoutMs: number,
	env: Env,
) {
	const hit = tiers.findIndex((t) => envValue(env, `${t}_BASE_URL`));
	const index = hit === -1 ? tiers.length - 1 : hit;
	const tier = tiers[index] ?? "LLM";
	const chain = tiers.slice(0, index + 1);
	const pick = (suffix: string) =>
		chain.map((t) => envValue(env, `${t}_${suffix}`)).find(Boolean);
	return {
		baseURL: envValue(env, `${tier}_BASE_URL`),
		apiKey: env[`${tier}_API_KEY`],
		thinking: pick("ENABLE_THINKING"),
		model: pick("MODEL"),
		timeoutMs: positiveInt(env[`${tiers[0]}_TIMEOUT_MS`], defaultTimeoutMs),
	};
}

function touchEndpoint(env: Env = process.env) {
	return tieredEndpoint(["TOUCH", "LLM"], 30_000, env);
}

export function touchAssistConfigured(env: Env = process.env) {
	const { baseURL, model } = touchEndpoint(env);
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

export function copilotEndpoint(env: Env = process.env) {
	return tieredEndpoint(["COPILOT", "TOUCH", "LLM"], 60_000, env);
}

export function copilotConfigured(env: Env = process.env) {
	const { baseURL, model } = copilotEndpoint(env);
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
			baseURL: envValue(process.env, "RESUME_BASE_URL"),
			apiKey: process.env.RESUME_API_KEY,
		};
	const alignURL = envValue(process.env, "ALIGN_BASE_URL");
	if (endpoint === "align" && alignURL)
		return { baseURL: alignURL, apiKey: process.env.ALIGN_API_KEY };
	const { baseURL, apiKey } = extractSettings();
	return { baseURL, apiKey };
}

function getModel(model: string, endpoint: ChatEndpoint) {
	const { baseURL, apiKey } = settings(endpoint);
	const { thinking, timeoutMs } = extractSettings();
	if (!baseURL || !model)
		throw new Error(
			"聊天端点未配置：需要调用所需的地址与模型（见 .env.example）",
		);
	return {
		timeoutMs,
		model: createOpenAICompatible({
			name: "talent-chat",
			baseURL,
			...(apiKey && { apiKey }),
			fetch: endpointPolicy({ timeoutMs, retries: RETRIES }),
			...(endpoint === "resume" ? {} : thinkingSwitch(thinking)),
		})(model),
	};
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
	const { model, timeoutMs } = getModel(agent.model, agent.endpoint);
	await generateText({
		model,
		tools: agent.tools,
		instructions: agent.instructions,
		prompt: agent.prompt,
		temperature: 0,
		maxRetries: 0,
		timeout: timeoutMs,
		toolChoice: "required",
		toolCallConcurrency: 1,
		prepareStep: agent.prepareStep,
		stopWhen: [agent.done, isStepCount(agent.maxSteps)],
	});
}
