import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import type { CONCLUSION_KINDS } from "./schema";
import type { Queryable } from "./transaction";

export type ConclusionKind = (typeof CONCLUSION_KINDS)[number];

const SEPARATOR = "\x1f";

/** 函数版本里的指纹：提示词、规约或目录的文字一变，版本跟着变。 */
export function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

/** 输入各部分按固定顺序拼接后取 SHA-256；SQL 侧用同一个分隔符拼，两边算出同一个键。 */
export function inputKey(...parts: string[]): string {
	return createHash("sha256").update(parts.join(SEPARATOR)).digest("hex");
}

export const inputKeySql = (...parts: string[]) =>
	`encode(sha256(convert_to(${parts.join(` || E'\\x1f' || `)}, 'UTF8')), 'hex')`;

/** Postgres JSONB 不允许孤立代理项或 \u0000。 */
export function storable(value: unknown): boolean {
	if (typeof value === "string")
		return value.isWellFormed() && !value.includes("\u0000");
	if (value && typeof value === "object")
		return Object.values(value).every(storable);
	return true;
}

export type Conclusion = { output: unknown; failed: boolean };

export async function readConclusions(
	client: Queryable,
	kind: ConclusionKind,
	fnVersion: string,
	keys: readonly string[],
): Promise<Map<string, Conclusion>> {
	if (!keys.length) return new Map();
	const { rows } = await client.query<Conclusion & { input_key: string }>(
		`select input_key, output, failed from conclusion
		 where kind = $1 and fn_version = $2 and input_key = any($3::text[])`,
		[kind, fnVersion, [...new Set(keys)]],
	);
	return new Map(rows.map(({ input_key, ...rest }) => [input_key, rest]));
}

/** 先到先得：同一个键已有结论时不改写，返回这次真正写进去的键。output 为 null 记作未能作答。 */
export async function saveConclusions(
	client: Queryable,
	kind: ConclusionKind,
	fnVersion: string,
	entries: readonly { inputKey: string; output: unknown }[],
	model?: string,
): Promise<Set<string>> {
	const unique = [
		...new Map(entries.map((entry) => [entry.inputKey, entry])).values(),
	];
	if (!unique.length) return new Set();
	const { rows } = await client.query<{ input_key: string }>(
		`insert into conclusion (kind, fn_version, input_key, output, failed, model)
		 select $1, $2, r.key, r.output, r.output is null, $4
		 from jsonb_to_recordset($3::jsonb) as r(key text, output jsonb)
		 order by r.key
		 on conflict (kind, fn_version, input_key) do nothing
		 returning input_key`,
		[
			kind,
			fnVersion,
			JSON.stringify(
				unique.map(({ inputKey: key, output }) => ({
					key,
					output: output ?? null,
				})),
			),
			model ?? null,
		],
	);
	return new Set(rows.map((row) => row.input_key));
}
