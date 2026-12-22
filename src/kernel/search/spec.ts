import { DomainError } from "../errors";
import {
	CONDITION_MAX,
	contentKey,
	draftsOf,
	identityKey,
	type QueryCondition,
	type SearchSpec,
	withIds,
} from "./query";

export type QueryInput =
	| { kind: "sentence"; text: string }
	| { kind: "spec"; spec: SearchSpec };

export function emptySpec(): SearchSpec {
	return { conditions: [] };
}

export function hasConditions(spec: SearchSpec): boolean {
	return spec.conditions.length > 0;
}

/** 仅校验结构；列与关系的白名单在服务端写入前核对（capabilities/search/turn-store.ts）。 */
export function sanitizeSpec(raw: unknown): SearchSpec {
	const list =
		raw && typeof raw === "object" && "conditions" in raw
			? raw.conditions
			: undefined;
	if (!Array.isArray(list)) throw new DomainError("查询格式无效");
	const conditions = withIds(draftsOf(list));
	if (list.length > 0 && conditions.length === 0)
		throw new DomainError("搜索条件无效");
	return { conditions };
}

/** 往现有条件后面追加；已经有的不重复加，停用着的同一条改为启用。 */
export function appended(
	base: readonly QueryCondition[],
	added: readonly QueryCondition[],
): QueryCondition[] {
	const next = [...base];
	for (const one of added) {
		const at = next.findIndex((c) => contentKey(c) === contentKey(one));
		const same = next[at];
		if (same) {
			const { off: _off, ...on } = same;
			next[at] = on;
		} else if (next.length < CONDITION_MAX) next.push(one);
	}
	return next;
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
