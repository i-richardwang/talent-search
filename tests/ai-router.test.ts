import assert from "node:assert/strict";
import { test } from "node:test";
import {
	TRUST_ZONE_RULES,
	TRUST_ZONES,
	TrustZoneViolation,
	zoneAllows,
} from "#/kernel/trust-zones";
import {
	assertZone,
	borrowedTier,
	languageModel,
	MODEL_PROFILES,
	profileConfigured,
	profileModel,
	profileZone,
	resolveEndpoint,
} from "#/platform/ai/router";

type Env = NodeJS.ProcessEnv;

const EVERY_OTHER_TIER: Env = {
	LLM_BASE_URL: "http://llm.invalid/v1",
	LLM_MODEL: "llm-model",
	LLM_API_KEY: "llm-key",
	LLM_TIMEOUT_MS: "1111",
	EXTRACT_BASE_URL: "http://extract.invalid/v1",
	EXTRACT_MODEL: "extract-model",
	EXTRACT_API_KEY: "extract-key",
	EXTRACT_TIMEOUT_MS: "2222",
	EXTRACT_ENABLE_THINKING: "true",
	COPILOT_BASE_URL: "http://copilot.invalid/v1",
	COPILOT_MODEL: "copilot-model",
};

test("每个模型档位只属于一个信任区，离线简历解析单独成区", () => {
	assert.deepEqual(
		Object.fromEntries(MODEL_PROFILES.map((p) => [p, profileZone(p)])),
		{
			understanding: "blind",
			assess: "blind",
			extract: "blind",
			align: "blind",
			review: "blind",
			copilot: "workspace",
			resume: "offline-pii",
		},
	);
	assert.equal(TRUST_ZONE_RULES["offline-pii"].borrows, false);
	assert.equal(TRUST_ZONE_RULES.blind.borrows, false);
});

test("信任区按可接触的数据从少到多：能承接多的区域也能承接少的，反过来不行", () => {
	const allowed = Object.fromEntries(
		TRUST_ZONES.map((caller) => [
			caller,
			TRUST_ZONES.filter((required) => zoneAllows(caller, required)),
		]),
	);
	assert.deepEqual(allowed, {
		blind: ["blind"],
		workspace: ["blind", "workspace"],
		"offline-pii": ["blind", "workspace", "offline-pii"],
	});
});

test("档位与信任区对不上时在发请求前拒绝，绕过类型也一样", () => {
	assert.throws(() => assertZone("resume", "blind"), TrustZoneViolation);
	assert.throws(() => assertZone("copilot", "blind"), TrustZoneViolation);
	assert.throws(
		() => assertZone("understanding", "workspace"),
		TrustZoneViolation,
	);
	assert.doesNotThrow(() => assertZone("resume", "offline-pii"));
	assert.throws(
		() => languageModel("resume" as "copilot", "workspace"),
		TrustZoneViolation,
	);
	assert.throws(
		() => languageModel("understanding" as "copilot", "workspace"),
		TrustZoneViolation,
	);
});

test("离线简历解析只读 RESUME_*：别档全配齐也不借用，时限不取抽取档", () => {
	assert.equal(profileConfigured("resume", EVERY_OTHER_TIER), false);
	const borrowed = resolveEndpoint("resume", EVERY_OTHER_TIER);
	assert.equal(borrowed.baseURL, undefined);
	assert.equal(borrowed.apiKey, undefined);
	assert.equal(borrowed.model, undefined);
	assert.equal(borrowed.thinking, "default");
	assert.equal(borrowed.timeoutMs, 180_000);

	const own = resolveEndpoint("resume", {
		...EVERY_OTHER_TIER,
		RESUME_BASE_URL: "http://resume.invalid/v1",
		RESUME_MODEL: "resume-model",
		RESUME_TIMEOUT_MS: "4321",
	});
	assert.equal(own.baseURL, "http://resume.invalid/v1");
	assert.equal(own.apiKey, undefined, "不借用其他档的密钥");
	assert.equal(own.timeoutMs, 4321);
	assert.equal(own.zone, "offline-pii");
	assert.equal(own.tier, "RESUME");
});

test("序列对齐：地址与密钥成对取自同一档，模型、思考开关与时限未单独配置时沿用抽取档", () => {
	const inherit = resolveEndpoint("align", EVERY_OTHER_TIER);
	assert.deepEqual(
		[
			inherit.tier,
			inherit.baseURL,
			inherit.apiKey,
			inherit.model,
			inherit.thinking,
			inherit.timeoutMs,
		],
		[
			"EXTRACT",
			"http://extract.invalid/v1",
			"extract-key",
			"extract-model",
			"on",
			2222,
		],
	);
	const own = resolveEndpoint("align", {
		...EVERY_OTHER_TIER,
		ALIGN_BASE_URL: "http://align.invalid/v1",
		ALIGN_TIMEOUT_MS: "3333",
		ALIGN_ENABLE_THINKING: "false",
	});
	assert.deepEqual(
		[own.tier, own.baseURL, own.apiKey, own.model, own.thinking, own.timeoutMs],
		[
			"ALIGN",
			"http://align.invalid/v1",
			undefined,
			"extract-model",
			"off",
			3333,
		],
	);
});

test("词表整理用抽取端点与 REVIEW_MODEL，未设时沿用抽取模型", () => {
	assert.equal(profileModel("review", EVERY_OTHER_TIER), "extract-model");
	assert.equal(
		profileModel("review", { ...EVERY_OTHER_TIER, REVIEW_MODEL: "review-m" }),
		"review-m",
	);
	assert.equal(
		resolveEndpoint("review", EVERY_OTHER_TIER).baseURL,
		"http://extract.invalid/v1",
	);
});

test("AI 助手没有独立端点时借用 LLM_* 并如实标出；已退役的 TOUCH_* 配了也不读", () => {
	assert.equal(borrowedTier(EVERY_OTHER_TIER), null);
	const {
		COPILOT_BASE_URL: _c,
		COPILOT_MODEL: _m,
		...llmOnly
	} = EVERY_OTHER_TIER;
	assert.equal(borrowedTier(llmOnly), "LLM");
	const retired = {
		...llmOnly,
		TOUCH_BASE_URL: "http://touch.invalid/v1",
		TOUCH_MODEL: "touch-model",
	};
	assert.equal(borrowedTier(retired), "LLM");
	assert.equal(resolveEndpoint("copilot", retired).model, "llm-model");
	assert.equal(resolveEndpoint("copilot", retired).zone, "workspace");
	assert.ok(!(MODEL_PROFILES as string[]).includes("touch"));
});

test("按调用时的配置解析端点，进程中途改配置立即生效", () => {
	const saved = process.env.LLM_MODEL;
	try {
		process.env.LLM_MODEL = "first";
		assert.equal(profileModel("understanding"), "first");
		process.env.LLM_MODEL = "second";
		assert.equal(profileModel("understanding"), "second");
	} finally {
		if (saved === undefined) delete process.env.LLM_MODEL;
		else process.env.LLM_MODEL = saved;
	}
});

test("核验继承盲区地址与模型，单次时限独立，限流与 5xx 重发一次", () => {
	const assess = resolveEndpoint("assess", EVERY_OTHER_TIER);
	assert.equal(assess.baseURL, EVERY_OTHER_TIER.LLM_BASE_URL);
	assert.equal(assess.apiKey, EVERY_OTHER_TIER.LLM_API_KEY);
	assert.equal(assess.model, EVERY_OTHER_TIER.LLM_MODEL);
	assert.equal(assess.timeoutMs, 60_000);
	assert.equal(assess.retries, 1);
	assert.equal(assess.budget, "request");
	assert.equal(
		resolveEndpoint("assess", { LLM_ASSESS_TIMEOUT_MS: "500" }).timeoutMs,
		500,
	);
});

test("AI 助手借用 LLM_* 时沿用它的时限；有自己的端点时只读自己的", () => {
	const borrowed: Env = {
		LLM_BASE_URL: "http://llm.invalid/v1",
		LLM_MODEL: "llm-model",
		LLM_TIMEOUT_MS: "1111",
	};
	assert.equal(resolveEndpoint("copilot", borrowed).timeoutMs, 1111);
	assert.equal(
		resolveEndpoint("copilot", { ...borrowed, COPILOT_TIMEOUT_MS: "2222" })
			.timeoutMs,
		2222,
	);
	assert.equal(resolveEndpoint("copilot", EVERY_OTHER_TIER).timeoutMs, 60_000);
});

test("查询理解每次请求各自计时，整次另有总时限；明确配置的总时限原样采用", () => {
	const endpoint = resolveEndpoint("understanding", EVERY_OTHER_TIER);
	assert.equal(endpoint.timeoutMs, 1111);
	assert.equal(endpoint.totalMs, 300_000);
	assert.equal(
		resolveEndpoint("understanding", { LLM_TIMEOUT_MS: "180000" }).totalMs,
		540_000,
	);
	assert.equal(
		resolveEndpoint("understanding", {
			LLM_TIMEOUT_MS: "180000",
			LLM_UNDERSTAND_TIMEOUT_MS: "500",
		}).totalMs,
		500,
	);
});

test("总时限只兜底：单次请求超时、等满退避再重发一次仍有余量；助手的总时限包得住它等的那次理解", () => {
	const RETRY_AFTER_MAX_MS = 60_000;
	for (const timeoutMs of [1_000, 60_000, 100_000, 119_000, 180_000, 600_000]) {
		const env = { LLM_TIMEOUT_MS: String(timeoutMs) };
		const understanding = resolveEndpoint("understanding", env);
		const copilot = resolveEndpoint("copilot", env);
		assert.equal(copilot.budget, "request");
		const retried = timeoutMs * 2 + RETRY_AFTER_MAX_MS;
		assert.ok((understanding.totalMs ?? 0) > retried, String(timeoutMs));
		assert.ok(
			(copilot.totalMs ?? 0) > (understanding.totalMs ?? 0) + retried,
			String(timeoutMs),
		);
	}
});

test("思考开关的写法缺省为 reasoning_effort，沿用关系与思考开关相同；写错的值报出是哪一项", () => {
	const param = (profile: (typeof MODEL_PROFILES)[number], env: Env = {}) =>
		resolveEndpoint(profile, env).thinkingParam;
	for (const profile of MODEL_PROFILES)
		assert.equal(param(profile), "reasoning_effort");

	const llm = { LLM_THINKING_PARAM: "chat_template_kwargs" };
	for (const profile of ["understanding", "assess", "copilot"] as const)
		assert.equal(param(profile, llm), "chat_template_kwargs");
	assert.equal(
		param("copilot", { ...EVERY_OTHER_TIER, ...llm }),
		"reasoning_effort",
		"有自己的端点时不读 LLM_*",
	);
	assert.equal(
		param("copilot", { ...llm, COPILOT_THINKING_PARAM: "flags" }),
		"flags",
	);

	const extract = { ...llm, EXTRACT_THINKING_PARAM: "flags" };
	for (const profile of ["extract", "align", "review"] as const)
		assert.equal(param(profile, extract), "flags");
	assert.equal(
		param("align", {
			...extract,
			ALIGN_THINKING_PARAM: "chat_template_kwargs",
		}),
		"chat_template_kwargs",
	);
	assert.equal(param("resume", extract), "reasoning_effort");
	assert.equal(param("resume", { RESUME_THINKING_PARAM: "flags" }), "flags");

	for (const [profile, key] of [
		["understanding", "LLM_THINKING_PARAM"],
		["copilot", "COPILOT_THINKING_PARAM"],
		["align", "ALIGN_THINKING_PARAM"],
		["resume", "RESUME_THINKING_PARAM"],
	] as const)
		assert.throws(
			() => param(profile, { [key]: "reasoning-effort" }),
			new RegExp(
				`${key}=reasoning-effort 无效，只能是 reasoning_effort、chat_template_kwargs、flags`,
			),
		);
});

test("温度缺省为 0；default 与 auto 表示不发送；没单独设的沿用同一端点的", () => {
	const temperature = (
		profile: (typeof MODEL_PROFILES)[number],
		env: Env = {},
	) => resolveEndpoint(profile, env).temperature;
	for (const profile of MODEL_PROFILES) assert.equal(temperature(profile), 0);
	assert.equal(
		temperature("understanding", { LLM_TEMPERATURE: "default" }),
		undefined,
	);
	assert.equal(
		temperature("understanding", { LLM_TEMPERATURE: " Auto " }),
		undefined,
	);
	assert.equal(temperature("understanding", { LLM_TEMPERATURE: "0.3" }), 0.3);
	assert.equal(temperature("understanding", { LLM_TEMPERATURE: "很高" }), 0);

	assert.equal(temperature("assess", { LLM_TEMPERATURE: "1" }), 1);
	assert.equal(
		temperature("assess", {
			LLM_TEMPERATURE: "default",
			LLM_ASSESS_TEMPERATURE: "0",
		}),
		0,
	);
	assert.equal(temperature("copilot", { LLM_TEMPERATURE: "1" }), 1);
	assert.equal(
		temperature("copilot", { ...EVERY_OTHER_TIER, LLM_TEMPERATURE: "1" }),
		0,
		"有自己的端点时不读 LLM_*",
	);
	assert.equal(temperature("align", { EXTRACT_TEMPERATURE: "0.2" }), 0.2);
	assert.equal(
		temperature("review", {
			EXTRACT_TEMPERATURE: "0.2",
			REVIEW_TEMPERATURE: "default",
		}),
		undefined,
	);
	assert.equal(
		temperature("resume", { LLM_TEMPERATURE: "1", EXTRACT_TEMPERATURE: "1" }),
		0,
	);
});
