import {
	contentKey,
	draftsOf,
	identityKey,
	type QueryCondition,
	type SearchSpec,
	withIds,
	withOff,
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
	return { conditions: withIds(draftsOf(list)) };
}

/** 往现有条件后面追加；已经有的不重复加，停用着的同一条改为启用。超出条数时由提交那一步拒绝。 */
export function appended(
	base: readonly QueryCondition[],
	added: readonly QueryCondition[],
): QueryCondition[] {
	const next = [...base];
	for (const one of added) {
		const at = next.findIndex((c) => contentKey(c) === contentKey(one));
		const same = next[at];
		if (same) {
			next[at] = withOff(same, null);
		} else next.push(one);
	}
	return next;
}

/** 用法变了也是改动，要让 HR 看见。 */
const entryKey = (c: QueryCondition) => `${c.mode}\u0001${identityKey(c)}`;

export function changesOf(
	base: readonly QueryCondition[],
	next: readonly QueryCondition[],
): {
	added: QueryCondition[];
	updated: QueryCondition[];
	removed: QueryCondition[];
} {
	const had = new Map(base.map((c) => [c.id, entryKey(c)]));
	const has = new Set(next.map((c) => c.id));
	return {
		added: next.filter((c) => !had.has(c.id)),
		updated: next.filter((c) => had.has(c.id) && had.get(c.id) !== entryKey(c)),
		removed: base.filter((c) => !has.has(c.id)),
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
				entryKey(c) === entryKey(n) &&
				Boolean(c.off) === Boolean(n.off)
			);
		})
	);
}
