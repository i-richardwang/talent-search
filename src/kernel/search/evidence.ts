import type { Route } from "#/kernel/experience";
import type { Claim } from "#/kernel/search/query";
import type { Evidence } from "./result";

const ROUTE_LABEL: Record<Route, string> = {
	role: "任职记录",
	title: "岗位",
	description: "简历原文",
	skill: "技能",
	department: "任职部门",
	company: "公司",
};

export function routeLabel(route: Route) {
	return ROUTE_LABEL[route];
}

/** 依赖调用方预先按展示顺序排好 evidence。 */
export function bestEvidencePerClaim(
	evidence: Evidence[],
	claims: readonly Claim[],
) {
	return claims.map((_, i) => evidence.find((e) => e.claim === i));
}
