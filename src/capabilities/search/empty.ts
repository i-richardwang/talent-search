import type { Claim, Exclusion, Query } from "#/kernel/search/query";
import { narrows, type SearchFilters } from "./params";

export type Overflow =
	| { kind: "overflowEvidence"; conditions: (Claim | Exclusion)[] }
	| { kind: "overflowPopulation" };

/** above 为已完整确认的最低职级档（最高档未完成时为 null）。 */
export type Incomplete = { above: string | null; mixed?: boolean };

export type Unmet = { nobody: string[] };

export type EmptyReason =
	| Overflow
	| { kind: "allDisabled" }
	/** ids：引用了当前部署未开放数据的条件，只出现在历史搜索里。 */
	| { kind: "disabledConditions"; ids: string[] }
	| { kind: "noConditions" }
	| { kind: "filtered" }
	| ({ kind: "unmet" } & Unmet)
	| ({ kind: "incomplete" } & Incomplete);

export function inactiveReason(query: Query): EmptyReason {
	return query.conditions.length > 0
		? { kind: "allDisabled" }
		: { kind: "noConditions" };
}

export async function emptyReason(input: {
	filters: SearchFilters;
	total: number;
	incomplete: Incomplete | undefined;
	nobody: () => Promise<string[]>;
}): Promise<EmptyReason | null> {
	const { filters, total, incomplete, nobody } = input;
	if (total > 0) return null;
	if (incomplete) return { kind: "incomplete", ...incomplete };
	if (narrows(filters)) return { kind: "filtered" };
	return { kind: "unmet", nobody: await nobody() };
}
