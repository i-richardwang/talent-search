import type { Engagement } from "#/lib/engagement";

export type { Route } from "#/db/schema";

export const ENGAGEMENT_FACTOR: Record<Engagement, number> = {
	主导: 1,
	做过: 0.85,
	提到: 0.7,
};

export const MAX_MATCH_SCORE = 100;
const MAX_MATCH_UPLIFT = 0.5;
export function matchFactor(score: number | null) {
	return score === null
		? 1
		: 1 + (MAX_MATCH_UPLIFT * (score - 1)) / (MAX_MATCH_SCORE - 1);
}

export const TENURE_HALF = 48;

export const RECENCY_HALF = 36;

export const BOOST_WEIGHT = 0.5;

export const RESULT_PAGE = 50;

// 超过此人数时明确返回达到加载上限，不静默截断总数和分面。
export const RESULT_MAX = 500;

export const MIN_MONTHS_BUCKETS = [6, 12, 24, 36] as const;

// 排名和分面在内存完成；超过上限时返回 overflow，不对事实静默截断。
export const FACT_MAX = 200_000;
