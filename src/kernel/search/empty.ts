import { type Claim, isLegacy, type SearchSpec } from "#/kernel/search/query";
import { narrows, type SearchFilters } from "./params";
import type { Reading } from "./verification";

/** 人或经历太多、列不出名单的原因。 */
export type Overflow =
	| { kind: "overflowEvidence"; conditions: Claim[] }
	| { kind: "overflowPopulation" };

/** 没有执行或人太多，名单列不出来的原因；这时没有人数可说。 */
export type UnlistedReason =
	| Overflow
	| { kind: "allDisabled" }
	/** 剩下的都是升级时换不成的旧条件，没有可以启用的。 */
	| { kind: "allLegacy" }
	/** ids：引用了当前部署未开放数据的条件，只出现在历史搜索里。 */
	| { kind: "disabledConditions"; ids: string[] }
	| { kind: "noConditions" };

export type Unmet = { nobody: string[] };

/** 名单查出来了，上面一个人也没有的原因。 */
export type EmptyReason =
	| { kind: "filtered" }
	/** 候选人都有，只是看过的无一符合。 */
	| { kind: "allExcluded"; excluded: number; remaining: number }
	| ({ kind: "unmet" } & Unmet);

/** 名单上没有人，或根本列不出名单的原因。 */
export type NoListReason = EmptyReason | UnlistedReason;

/** 名单出不来的原因，说给助手、外部令牌与命令行。 */
export function overflowText(overflow: Overflow): string {
	return overflow.kind === "overflowEvidence"
		? `${overflow.conditions.map((c) => `「${c.label}」`).join("")}太常见，找到的人太多，列不出名单。请换一个更具体的说法，或再加别的条件缩小范围`
		: "找到的人太多，列不出名单。请再加一个经历或技能缩小范围";
}

/** 未执行或列不出名单的原因，说给助手、外部令牌与命令行。 */
export function unlistedText(reason: UnlistedReason): string {
	switch (reason.kind) {
		case "overflowEvidence":
		case "overflowPopulation":
			return overflowText(reason);
		case "noConditions":
			return "当前没有搜索条件，还没有执行检索";
		case "allDisabled":
			return "搜索条件都已停用，还没有执行检索";
		case "allLegacy":
			return "旧搜索条件已停用，无法直接执行，请重新整理条件";
		case "disabledConditions":
			return "部分搜索条件依赖当前版本未开放的数据，无法执行";
	}
}

export function inactiveReason(spec: SearchSpec): UnlistedReason {
	if (spec.conditions.length === 0) return { kind: "noConditions" };
	return spec.conditions.every(isLegacy)
		? { kind: "allLegacy" }
		: { kind: "allDisabled" };
}

/** pool 是按条件与筛选圈出的候选人数，total 是其中已确认的人数。还在核验时不算没有结果。 */
export async function emptyReason(input: {
	filters: SearchFilters;
	pool: number;
	total: number;
	reading: Pick<Reading, "excluded" | "remaining" | "frontierUnread">;
	nobody: () => Promise<string[]>;
}): Promise<EmptyReason | null> {
	const { filters, pool, total, reading, nobody } = input;
	if (total > 0) return null;
	if (pool > 0) {
		const { excluded, remaining, frontierUnread } = reading;
		return frontierUnread > 0
			? null
			: { kind: "allExcluded", excluded, remaining };
	}
	if (narrows(filters)) return { kind: "filtered" };
	return { kind: "unmet", nobody: await nobody() };
}
