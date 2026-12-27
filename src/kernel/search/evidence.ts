import { ROUTE_LABEL, type Route } from "#/kernel/experience";
import type { Claim } from "#/kernel/search/query";
import type { Evidence } from "./result";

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
