/** 把旧格式的搜索条件换成判断树：按栏位写的直接拼，存着 SQL 的重新解析。换完核对全部记录，可重复运行。 */
import "@tanstack/react-start/server-only";
import { parseArgs } from "node:util";
import { scanSync } from "libpg-query";
import type { ClientBase } from "pg";
import { ALL_MODULES } from "#/kernel/modules";
import {
	type ExperienceFields,
	experienceCondition,
	type PersonFields,
	personCondition,
} from "#/kernel/search/fields";
import {
	type DraftCondition,
	draftsOf,
	type SearchSpec,
	whereDraftsOf,
	withIds,
} from "#/kernel/search/query";
import { pool } from "#/platform/db";
import { conditionFromWhere, parserReady } from "#/platform/db/sandbox";
import { withTransaction } from "#/platform/db/transaction";

type Legacy = Record<string, unknown>;
type Refused = { turnId: string; label: string; problem: string };

/** 早期的条件用工号列 emp_id 关联；只换标识符，同名的参数和文字不动。 */
function personKeys(where: string) {
	const bytes = Buffer.from(where);
	const tokens = scanSync(where).tokens;
	const parts: Buffer[] = [];
	let offset = 0;
	for (const [i, t] of tokens.entries()) {
		if (t.tokenName !== "IDENT" || !/^(?:emp_id|"emp_id")$/i.test(t.text))
			continue;
		const prev = tokens[i - 1];
		if (prev?.text === ":" && prev.end === t.start) continue;
		parts.push(
			bytes.subarray(offset, t.start),
			Buffer.from(t.text.startsWith('"') ? '"person_id"' : "person_id"),
		);
		offset = t.end;
	}
	return offset
		? Buffer.concat([...parts, bytes.subarray(offset)]).toString()
		: where;
}

async function upgraded(entry: Legacy): Promise<DraftCondition | string> {
	const unreadable = "写法认不出来";
	if ("predicate" in entry) return draftsOf([entry])[0] ?? unreadable;
	if (entry.about === "experience")
		return experienceCondition(entry as ExperienceFields) ?? unreadable;
	if (entry.about === "person")
		return personCondition(entry as PersonFields) ?? unreadable;
	const [written] = whereDraftsOf([entry]);
	if (!written) return unreadable;
	const read = await conditionFromWhere(
		{ ...written, where: personKeys(written.where) },
		ALL_MODULES,
	);
	return read.ok ? read.condition : read.problem;
}

/** 换不了的条件默认一条都不丢，整批不生效并列出来；drop 时去掉这些条件，其余照换。 */
export async function upgradeSearchSpecs(
	client: ClientBase,
	{ table = "search_turn", drop = false } = {},
): Promise<{ changed: number; dropped: Refused[] }> {
	await parserReady();
	const { rows } = await client.query<{
		id: string;
		spec: { conditions: Legacy[] };
	}>(
		`select id, spec from ${table}
		 where jsonb_path_exists(spec, '$.conditions[*] ? (!(@.predicate.type() == "object"))')
		 order by id for update`,
	);
	const refused: Refused[] = [];
	const next: { id: string; spec: SearchSpec }[] = [];
	for (const { id, spec } of rows) {
		const kept: DraftCondition[] = [];
		for (const entry of spec.conditions) {
			const one = await upgraded(entry);
			if (typeof one === "string")
				refused.push({
					turnId: id,
					label: String(entry.label ?? "没有名字的条件"),
					problem: one,
				});
			else kept.push(one);
		}
		next.push({ id, spec: { conditions: withIds(kept) } });
	}
	if (refused.length > 0 && !drop)
		throw new Error(
			`有 ${refused.length} 条旧条件换不了，什么都没有改。加 --drop-unsupported 会从这些搜索里去掉它们（名单会变宽）：\n${refused.map(lineOf).join("\n")}`,
		);
	for (const { id, spec } of next)
		await client.query(`update ${table} set spec=$2 where id=$1`, [id, spec]);
	return { changed: next.length, dropped: refused };
}

const lineOf = ({ turnId, label, problem }: Refused) =>
	`  ${turnId}「${label}」：${problem}`;

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			options: { "drop-unsupported": { type: "boolean", default: false } },
		});
		const { changed, dropped } = await withTransaction(async (client) => {
			const result = await upgradeSearchSpecs(client, {
				drop: values["drop-unsupported"],
			});
			await client.query(
				"alter table search_turn validate constraint search_turn_spec_canonical",
			);
			return result;
		});
		console.log(`已升级 ${changed} 次搜索的条件`);
		if (dropped.length > 0)
			console.log(
				`去掉了 ${dropped.length} 条换不了的条件：\n${dropped.map(lineOf).join("\n")}`,
			);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	} finally {
		await pool.end();
	}
}
