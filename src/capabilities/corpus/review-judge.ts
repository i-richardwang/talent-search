import "@tanstack/react-start/server-only";
import type { Judge } from "#/kernel/task";
import { profileConfigured } from "#/platform/ai/router";

type Env = NodeJS.ProcessEnv;

/** 不连数据库也能判定，部署体检按同一套规则核对待查配置。 */
export function reviewJudge(env: Env = process.env): Judge {
	const value = env.REVIEW_JUDGE?.trim();
	if (!value) return profileConfigured("review", env) ? "model" : "off";
	if (value !== "model" && value !== "external" && value !== "off")
		throw new Error(
			`REVIEW_JUDGE=${value} 无效，只能是 model、external 或 off`,
		);
	if (value === "model" && !profileConfigured("review", env))
		throw new Error(
			"REVIEW_JUDGE=model 需要 EXTRACT_BASE_URL 与 REVIEW_MODEL 或 EXTRACT_MODEL",
		);
	return value;
}

/** 外部整理接口是否开放；未开放时接口回 404 以区别于 401。 */
export function reviewApiOpen(env: Env = process.env): boolean {
	return reviewToken(env) !== undefined;
}

/** 外部整理接口的令牌须独立于 DERIVE_TOKEN；未开放外部整理或令牌不合规时为空。 */
export function reviewToken(env: Env = process.env): string | undefined {
	const token = env.REVIEW_TOKEN?.trim();
	return reviewJudge(env) === "external" &&
		token &&
		token !== env.DERIVE_TOKEN?.trim()
		? token
		: undefined;
}
