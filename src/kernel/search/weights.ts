import type { Engagement } from "#/kernel/engagement";
import type { Route } from "#/kernel/experience";

/** 命中强度：技能看投入，没写投入的按做过算；其余看写在哪一处。段内去重与排名都只用这一套。 */
export const ENGAGEMENT_WEIGHT: Record<Engagement, number> = {
	主导: 1,
	做过: 0.85,
	提到: 0.7,
};
export const UNSTATED_ENGAGEMENT: Engagement = "做过";

export const ROUTE_WEIGHT: Record<Exclude<Route, "skill">, number> = {
	role: 1,
	title: 1,
	description: 0.65,
	department: 0.6,
	company: 0.55,
};

export const TENURE_HALF = 48;

export const RECENCY_HALF = 36;

export const BOOST_WEIGHT = 0.5;

export const RESULT_PAGE = 50;

// 超过此人数时明确返回达到加载上限，不静默截断总数和分面。
export const RESULT_MAX = 500;

// 排名和分面在内存完成；超过上限时返回 overflow，不对事实静默截断。
export const FACT_MAX = 200_000;
