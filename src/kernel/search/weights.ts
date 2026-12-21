import type { Engagement } from "#/kernel/engagement";

export type { Route } from "#/platform/db/schema";

export const ENGAGEMENT_FACTOR: Record<Engagement, number> = {
	主导: 1,
	做过: 0.85,
	提到: 0.7,
};

export const DESCRIPTION_WEIGHT = 0.75;
export const MAX_MATCH_SCORE = 100;
const MAX_MATCH_UPLIFT = 0.5;
export function matchFactor(score: number | null) {
	return score === null
		? 1
		: 1 + (MAX_MATCH_UPLIFT * (score - 1)) / (MAX_MATCH_SCORE - 1);
}

/** 边界结论按模型给的分连续折算，始终低于符合；没给分时取中间值。 */
export function borderlineFactor(score: number | null) {
	return score === null ? 0.75 : 0.55 + (0.35 * score) / MAX_MATCH_SCORE;
}
/** 已核验不符的段不参与打分，这个系数只用来把它排在同一人其他证据之后。 */
export const UNFIT_FACTOR = 0.15;

export const TENURE_HALF = 48;

export const RECENCY_HALF = 36;

export const BOOST_WEIGHT = 0.5;

export const RESULT_PAGE = 50;

// 超过此人数时明确返回达到加载上限，不静默截断总数和分面。
export const RESULT_MAX = 500;

// 排名和分面在内存完成；超过上限时返回 overflow，不对事实静默截断。
export const FACT_MAX = 200_000;
