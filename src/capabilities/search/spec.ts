import { compileConditions } from "./compile";
import { type Condition, conditionsOf } from "./condition";
import {
	draftsOf,
	identityKey,
	type Query,
	type QueryCondition,
	withIds,
} from "./query";

/** { query } 为对话生成的 SQL 条件，{ conditions } 为关键词表单与历史持久化格式。 */
export type SearchSpec = { conditions: Condition[] } | { query: Query };

export type QueryInput =
	| { kind: "sentence"; text: string }
	| { kind: "spec"; spec: SearchSpec };

export function emptySpec(): SearchSpec {
	return { conditions: [] };
}

export function hasConditions(spec: SearchSpec): boolean {
	return ("query" in spec ? spec.query : spec).conditions.length > 0;
}

export function queryOfSpec(spec: SearchSpec): Query {
	return "query" in spec ? spec.query : compileConditions(spec.conditions);
}

export function activeConditions(spec: SearchSpec | null) {
	return spec ? queryOfSpec(spec).conditions.filter((c) => !c.off) : [];
}

/** 仅校验结构；SQL where 白名单校验在服务端写入前进行（server/turn.ts）。 */
export function sanitizeSpec(raw: unknown): SearchSpec {
	const query =
		raw && typeof raw === "object" && "query" in raw ? raw.query : undefined;
	const table = query === undefined ? raw : query;
	if (
		!table ||
		typeof table !== "object" ||
		!("conditions" in table) ||
		!Array.isArray(table.conditions)
	)
		throw new Error("查询格式无效");
	const list = table.conditions;
	const spec =
		query === undefined
			? { conditions: conditionsOf(list) }
			: { query: { conditions: withIds(draftsOf(list)) } };
	if (list.length > 0 && !hasConditions(spec)) throw new Error("搜索条件无效");
	return spec;
}

export function changesOf(
	base: readonly QueryCondition[],
	next: readonly QueryCondition[],
): { added: QueryCondition[]; removed: QueryCondition[] } {
	const had = new Set(base.map(identityKey));
	const has = new Set(next.map(identityKey));
	return {
		added: next.filter((c) => !had.has(identityKey(c))),
		removed: base.filter((c) => !has.has(identityKey(c))),
	};
}

export function sameConditions(
	base: readonly QueryCondition[],
	next: readonly QueryCondition[],
): boolean {
	return (
		base.length === next.length &&
		base.every((c, i) => {
			const n = next[i];
			return (
				n !== undefined &&
				identityKey(c) === identityKey(n) &&
				Boolean(c.off) === Boolean(n.off)
			);
		})
	);
}
