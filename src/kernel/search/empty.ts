import { type Claim, isLegacy, type SearchSpec } from "#/kernel/search/query";
import { narrows, type SearchFilters } from "./params";

export type Overflow =
	| { kind: "overflowEvidence"; conditions: Claim[] }
	| { kind: "overflowPopulation" };

export type Unmet = { nobody: string[] };

export type EmptyReason =
	| Overflow
	| { kind: "allDisabled" }
	/** 剩下的都是升级时换不成的旧条件，没有可以启用的。 */
	| { kind: "allLegacy" }
	/** ids：引用了当前部署未开放数据的条件，只出现在历史搜索里。 */
	| { kind: "disabledConditions"; ids: string[] }
	| { kind: "noConditions" }
	| { kind: "filtered" }
	| ({ kind: "unmet" } & Unmet);

export function inactiveReason(spec: SearchSpec): EmptyReason {
	if (spec.conditions.length === 0) return { kind: "noConditions" };
	return spec.conditions.every(isLegacy)
		? { kind: "allLegacy" }
		: { kind: "allDisabled" };
}

export async function emptyReason(input: {
	filters: SearchFilters;
	total: number;
	nobody: () => Promise<string[]>;
}): Promise<EmptyReason | null> {
	const { filters, total, nobody } = input;
	if (total > 0) return null;
	if (narrows(filters)) return { kind: "filtered" };
	return { kind: "unmet", nobody: await nobody() };
}
