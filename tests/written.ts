import type { QueryCondition, WhereText } from "#/kernel/search/query";
import { scopeOf } from "#/platform/db/predicate-sql";
import { parserReady, whereToPredicate } from "#/platform/db/sandbox";

await parserReady();

/** 按模型平时写的 SQL 写一条条件；测试先建好临时 schema 再动态导入本文件。 */
export function written({
	where,
	params = {},
	...head
}: Omit<QueryCondition, "predicate"> & WhereText): QueryCondition {
	const parsed = whereToPredicate(where, params, scopeOf(head));
	if (!parsed.ok) throw new Error(`「${head.label}」${parsed.problem}`);
	return { ...head, predicate: parsed.predicate };
}
