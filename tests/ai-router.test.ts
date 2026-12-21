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
	TOUCH_BASE_URL: "http://touch.invalid/v1",
	TOUCH_MODEL: "touch-model",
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
			embed: "blind",
			copilot: "workspace",
			touch: "workspace",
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
		() => languageModel("understanding" as "touch", "workspace"),
		TrustZoneViolation,
	);
});

test("离线简历解析只读 RESUME_*：别档全配齐也不借用，时限不取抽取档", () => {
	assert.equal(profileConfigured("resume", EVERY_OTHER_TIER), false);
	const borrowed = resolveEndpoint("resume", EVERY_OTHER_TIER);
	assert.equal(borrowed.baseURL, undefined);
	assert.equal(borrowed.apiKey, undefined);
	assert.equal(borrowed.model, undefined);
	assert.equal(borrowed.thinking, undefined);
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
			"true",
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
			"false",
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

test("工作台区依次回退并如实标出借用的档；嵌入还要缓存空间标识", () => {
	assert.equal(borrowedTier("copilot", EVERY_OTHER_TIER), null);
	const {
		COPILOT_BASE_URL: _c,
		COPILOT_MODEL: _m,
		...noCopilot
	} = EVERY_OTHER_TIER;
	assert.equal(borrowedTier("copilot", noCopilot), "TOUCH");
	const { TOUCH_BASE_URL: _t, TOUCH_MODEL: _n, ...llmOnly } = noCopilot;
	assert.equal(borrowedTier("copilot", llmOnly), "LLM");
	assert.equal(borrowedTier("touch", llmOnly), "LLM");
	assert.equal(resolveEndpoint("touch", llmOnly).model, "llm-model");
	assert.equal(resolveEndpoint("touch", llmOnly).zone, "workspace");

	const embed = {
		EMBED_BASE_URL: "http://embed.invalid/v1",
		EMBED_MODEL: "embed-model",
	};
	assert.equal(profileConfigured("embed", embed), false);
	assert.ok(profileConfigured("embed", { ...embed, EMBED_SPACE_ID: "v1" }));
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

test("核验继承盲区地址与模型，单人时限独立且不重试网络错误", () => {
	const assess = resolveEndpoint("assess", EVERY_OTHER_TIER);
	assert.equal(assess.baseURL, EVERY_OTHER_TIER.LLM_BASE_URL);
	assert.equal(assess.apiKey, EVERY_OTHER_TIER.LLM_API_KEY);
	assert.equal(assess.model, EVERY_OTHER_TIER.LLM_MODEL);
	assert.equal(assess.timeoutMs, 25000);
	assert.equal(assess.retries, 0);
	assert.equal(assess.budget, "request");
	assert.equal(
		resolveEndpoint("assess", { LLM_ASSESS_TIMEOUT_MS: "500" }).timeoutMs,
		500,
	);
});
