import "@tanstack/react-start/server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import { positiveInt } from "#/kernel/env";
import { type TrustZone, TrustZoneViolation } from "#/kernel/trust-zones";
import { endpointPolicy, thinkingSwitch, usageIfAccepted } from "./endpoint";

type Env = NodeJS.ProcessEnv;

/** 同时发出的核验请求数：pass 是一次核验自己的上限，requests 是整个进程的上限。 */
export function verificationConcurrency(env: Env = process.env) {
	return {
		pass: positiveInt(env.LLM_VERIFY_CONCURRENCY, 4),
		requests: positiveInt(env.LLM_ASSESS_CONCURRENCY, 8),
	};
}

/**
 * 时限口径：request 每次 HTTP 请求（含重试）各自计时，配了 totalMs 时整次对话另有总时限；
 * total 覆盖整次多步对话；stepped 每步单独计时，整轮再给三倍余量。
 */
type Budget = "request" | "total" | "stepped";

type Resolved = {
	/** 命中地址的配置档（环境变量前缀）。 */
	tier: string;
	baseURL: string | undefined;
	apiKey: string | undefined;
	model: string | undefined;
	thinking: string | undefined;
	/** 不设时按 0；undefined 表示不发这个参数，由端点自己决定。 */
	temperature: number | undefined;
	timeoutMs: number;
	totalMs?: number;
	maxOutputTokens?: number;
};

type ProfileSpec = {
	zone: TrustZone;
	retries: number;
	budget: Budget;
	/** 需要哪些配置项才算接通，用于报错。 */
	requires: string;
	resolve: (env: Env) => Resolved;
};

const value = (env: Env, key: string) => env[key]?.trim() || undefined;

/** 有些推理模型只收默认温度，显式传任何值都报 400：设成 default 或 auto 时不发送。 */
function temperatureOf(setting: string | undefined): number | undefined {
	if (setting && /^(default|auto)$/i.test(setting)) return undefined;
	const parsed = Number(setting ?? 0);
	return parsed >= 0 ? parsed : 0;
}

function prefixed(env: Env, prefix: string, timeoutMs: number): Resolved {
	return {
		tier: prefix,
		baseURL: value(env, `${prefix}_BASE_URL`),
		apiKey: value(env, `${prefix}_API_KEY`),
		model: value(env, `${prefix}_MODEL`),
		thinking: value(env, `${prefix}_ENABLE_THINKING`),
		temperature: temperatureOf(value(env, `${prefix}_TEMPERATURE`)),
		timeoutMs: positiveInt(env[`${prefix}_TIMEOUT_MS`], timeoutMs),
	};
}

/** 按档位回退解析交互端点：密钥随命中地址的那一档，其余设置取命中档及更高档里最先配置的，不读更低档的。 */
function tiered(env: Env, tiers: readonly string[], timeoutMs: number) {
	const hit = tiers.findIndex((t) => value(env, `${t}_BASE_URL`));
	const index = hit === -1 ? tiers.length - 1 : hit;
	const tier = tiers[index] ?? "LLM";
	const chain = tiers.slice(0, index + 1);
	const pick = (suffix: string) =>
		chain.map((t) => value(env, `${t}_${suffix}`)).find(Boolean);
	return {
		tier,
		baseURL: value(env, `${tier}_BASE_URL`),
		apiKey: value(env, `${tier}_API_KEY`),
		model: pick("MODEL"),
		thinking: pick("ENABLE_THINKING"),
		temperature: temperatureOf(pick("TEMPERATURE")),
		timeoutMs: positiveInt(pick("TIMEOUT_MS"), timeoutMs),
	};
}

const PROFILES = {
	understanding: {
		zone: "blind",
		retries: 1,
		budget: "request",
		requires: "LLM_BASE_URL 与 LLM_MODEL",
		resolve: (env) => ({
			...prefixed(env, "LLM", 60_000),
			totalMs: positiveInt(env.LLM_UNDERSTAND_TIMEOUT_MS, 120_000),
			maxOutputTokens: positiveInt(env.LLM_MAX_OUTPUT_TOKENS, 16_000),
		}),
	},
	assess: {
		zone: "blind",
		retries: 1,
		budget: "request",
		requires: "LLM_BASE_URL 与 LLM_MODEL",
		resolve: (env) => ({
			...prefixed(env, "LLM", 25_000),
			temperature: temperatureOf(
				value(env, "LLM_ASSESS_TEMPERATURE") ?? value(env, "LLM_TEMPERATURE"),
			),
			timeoutMs: positiveInt(env.LLM_ASSESS_TIMEOUT_MS, 25_000),
		}),
	},
	extract: {
		zone: "blind",
		retries: 4,
		budget: "total",
		requires: "EXTRACT_BASE_URL 与 EXTRACT_MODEL",
		resolve: (env) => prefixed(env, "EXTRACT", 180_000),
	},
	align: {
		zone: "blind",
		retries: 4,
		budget: "total",
		requires:
			"ALIGN_BASE_URL 或 EXTRACT_BASE_URL，以及 ALIGN_MODEL 或 EXTRACT_MODEL",
		// 地址与密钥成对取自同一档；其余设置未单独配置时沿用抽取档。
		resolve: (env) => {
			const extract = prefixed(env, "EXTRACT", 180_000);
			const own = value(env, "ALIGN_BASE_URL");
			return {
				tier: own ? "ALIGN" : "EXTRACT",
				baseURL: own ?? extract.baseURL,
				apiKey: own ? value(env, "ALIGN_API_KEY") : extract.apiKey,
				model: value(env, "ALIGN_MODEL") ?? extract.model,
				thinking: value(env, "ALIGN_ENABLE_THINKING") ?? extract.thinking,
				temperature: temperatureOf(
					value(env, "ALIGN_TEMPERATURE") ?? value(env, "EXTRACT_TEMPERATURE"),
				),
				timeoutMs: positiveInt(env.ALIGN_TIMEOUT_MS, extract.timeoutMs),
			};
		},
	},
	review: {
		zone: "blind",
		retries: 4,
		budget: "total",
		requires: "EXTRACT_BASE_URL 与 REVIEW_MODEL 或 EXTRACT_MODEL",
		resolve: (env) => {
			const extract = prefixed(env, "EXTRACT", 180_000);
			return {
				...extract,
				model: value(env, "REVIEW_MODEL") ?? extract.model,
				temperature: temperatureOf(
					value(env, "REVIEW_TEMPERATURE") ?? value(env, "EXTRACT_TEMPERATURE"),
				),
			};
		},
	},
	copilot: {
		zone: "workspace",
		retries: 1,
		budget: "stepped",
		requires: "COPILOT_* 或 LLM_* 的地址与模型",
		resolve: (env) => tiered(env, ["COPILOT", "LLM"], 60_000),
	},
	// 离线视觉端点只读 RESUME_*，任何配置项都不回退到别的档，避免含个人信息的整页内容流向其他端点。
	resume: {
		zone: "offline-pii",
		retries: 4,
		budget: "total",
		requires: "RESUME_BASE_URL 与 RESUME_MODEL",
		resolve: (env) => prefixed(env, "RESUME", 180_000),
	},
} as const satisfies Record<string, ProfileSpec>;

export type ModelProfile = keyof typeof PROFILES;
export type ChatProfile = ModelProfile;
export type ZoneOf<P extends ModelProfile> = (typeof PROFILES)[P]["zone"];

export const MODEL_PROFILES = Object.keys(PROFILES) as ModelProfile[];

export type Endpoint = Resolved & {
	profile: ModelProfile;
	zone: TrustZone;
	retries: number;
	budget: Budget;
};

export function profileZone(profile: ModelProfile): TrustZone {
	return PROFILES[profile].zone;
}

/** 类型已约束档位与信任区一致；运行期再核一次，防止经 any 或动态拼接绕过。 */
export function assertZone(profile: ModelProfile, zone: TrustZone): void {
	if (PROFILES[profile]?.zone !== zone)
		throw new TrustZoneViolation(
			`${profile} 档位不属于 ${zone} 信任区，拒绝发起调用`,
		);
}

// 以下读取默认取进程环境；部署体检传入待查的配置，与服务按同一套规则判定。

export function resolveEndpoint(
	profile: ModelProfile,
	env: Env = process.env,
): Endpoint {
	const spec: ProfileSpec = PROFILES[profile];
	return {
		...spec.resolve(env),
		profile,
		zone: spec.zone,
		retries: spec.retries,
		budget: spec.budget,
	};
}

export function profileConfigured(
	profile: ModelProfile,
	env: Env = process.env,
): boolean {
	const { baseURL, model } = resolveEndpoint(profile, env);
	return Boolean(baseURL && model);
}

/** 未配置时为空串；模型名参与解析结果的缓存标识。 */
export function profileModel(
	profile: ModelProfile,
	env: Env = process.env,
): string {
	return resolveEndpoint(profile, env).model ?? "";
}

/** AI 助手是否借用了 LLM_* 的端点：本地调试可用，生产环境须指向独立的合规端点。 */
export function borrowedTier(env: Env = process.env): string | null {
	const { tier } = resolveEndpoint("copilot", env);
	return tier === "COPILOT" ? null : tier;
}

function configuredEndpoint(profile: ModelProfile) {
	const endpoint = resolveEndpoint(profile);
	if (!profileConfigured(profile))
		throw new Error(
			`模型端点未配置：需要 ${PROFILES[profile].requires}（见 .env.example）`,
		);
	return endpoint;
}

/** onRetry 在这次调用的某个请求被重发时回调，供度量计数。 */
export function languageModel<P extends ChatProfile>(
	profile: P,
	zone: ZoneOf<P>,
	onRetry?: () => void,
): { model: LanguageModel; endpoint: Endpoint; modelId: string } {
	assertZone(profile, zone);
	const endpoint = configuredEndpoint(profile);
	const modelId = endpoint.model as string;
	const provider = createOpenAICompatible({
		name: `talent-${endpoint.profile}`,
		baseURL: endpoint.baseURL as string,
		...(endpoint.apiKey && { apiKey: endpoint.apiKey }),
		// 流式回答缺省不带用量，要明确要。
		includeUsage: true,
		fetch: usageIfAccepted(
			endpointPolicy({
				timeoutMs: endpoint.timeoutMs,
				retries: endpoint.retries,
				onRetry,
			}),
		),
		...thinkingSwitch(endpoint.thinking),
	});
	return { model: provider(modelId), endpoint, modelId };
}
