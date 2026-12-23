/**
 * 把旧格式的搜索条件换成判断树：按栏位写的直接拼，存着 SQL 的重新解析。换完核对全部记录，可重复运行。
 * 换不了的不替人猜：默认整批不动并列出来；加 --drop-unsupported 时停用它们，名称留在搜索里。
 */
import "@tanstack/react-start/server-only";
import { parseArgs } from "node:util";
import { scanSync } from "libpg-query";
import type { ClientBase } from "pg";
import { FILTER_LIST_MAX } from "#/kernel/dimensions";
import { ALL_MODULES } from "#/kernel/modules";
import {
	type ExperienceFields,
	experienceCondition,
	type PersonFields,
	personCondition,
	VALUES_MAX,
} from "#/kernel/search/fields";
import {
	type DraftCondition,
	guardedExclusion,
	legacyCondition,
	readDraft,
	readWhereDraft,
	type SearchSpec,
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

const LISTS = ["what", "company", "department", "companyTag"] as const;
const FIELDS = {
	experience: [...LISTS, "kind", "minMonths"],
	person: ["field", "values", "atLeast"],
};
const COMMON = ["about", "mode", "off", "id", "label"];

/** 按栏位拼条件时认不出的取值会被略过；换旧条件不能这样，少一个取值意思就变了：逐项都要认得出来。 */
function fromFields(entry: Legacy): DraftCondition | null {
	const person = entry.about === "person";
	const known = [...COMMON, ...FIELDS[person ? "person" : "experience"]];
	if (Object.keys(entry).some((key) => !known.includes(key))) return null;
	const valuesOf = (key: string) =>
		entry[key] === undefined ? [] : [entry[key]].flat();
	if (person) {
		const fields = entry as PersonFields;
		const values = valuesOf("values") as string[];
		const { field } = fields;
		return values.length <= FILTER_LIST_MAX &&
			values.every((v) => personCondition({ field, values: [v] }))
			? personCondition(fields)
			: null;
	}
	const read = (one: Legacy) => experienceCondition(one as ExperienceFields);
	const recognized =
		LISTS.every(
			(key) =>
				valuesOf(key).length <=
					(key === "what" ? VALUES_MAX : FILTER_LIST_MAX) &&
				valuesOf(key).every((v) => read({ [key]: [v] })),
		) &&
		valuesOf("kind").every((kind) => read({ kind })) &&
		valuesOf("minMonths").every((minMonths) => read({ minMonths }));
	return recognized ? read(entry) : null;
}

/** 当时没有名称的条件，用它填过的取值当名称，HR 才认得出是哪条。 */
function named(entry: Legacy): Legacy {
	const values = [...LISTS, "values", "atLeast"].flatMap(
		(key) => entry[key] ?? [],
	);
	return {
		...entry,
		from: entry.from ?? entry.about,
		label: entry.label || values.join("、"),
	};
}

async function upgraded(raw: Legacy): Promise<DraftCondition | string> {
	const unreadable = "写法认不出来";
	// 早先还有过别的停用标记，当时一样不参与检索，照旧停用
	const entry = raw.off && raw.off !== "legacy" ? { ...raw, off: "user" } : raw;
	if ("predicate" in entry) {
		const draft = readDraft(entry);
		return draft.ok ? draft.value : draft.problem;
	}
	if (entry.about !== undefined) return fromFields(entry) ?? unreadable;
	const written = readWhereDraft(entry);
	if (!written.ok) return written.problem;
	const read = await conditionFromWhere(
		{ ...written.value, where: personKeys(written.value.where) },
		ALL_MODULES,
	);
	// 当时的正则只搜任职记录、岗位与技能，照原来的范围排除，不因来源变多而多排除人
	return read.ok ? guardedExclusion(read.condition) : read.problem;
}

/** 换不了的条件默认整批不生效并列出来；retire 时停用这些条件、只留名称，其余照换。 */
export async function upgradeSearchSpecs(
	client: ClientBase,
	{ table = "search_turn", retire = false } = {},
): Promise<{ changed: number; retired: Refused[] }> {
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
			if (typeof one !== "string") {
				kept.push(one);
				continue;
			}
			const legacy = legacyCondition(named(entry));
			kept.push(legacy);
			refused.push({ turnId: id, label: legacy.label, problem: one });
		}
		next.push({ id, spec: { conditions: withIds(kept) } });
	}
	if (refused.length > 0 && !retire)
		throw new Error(
			`有 ${refused.length} 条旧条件换不了，什么都没有改。加 --drop-unsupported 会停用它们：名称留在搜索里，不再参与筛选（名单会变宽）：\n${refused.map(lineOf).join("\n")}`,
		);
	for (const { id, spec } of next)
		await client.query(`update ${table} set spec=$2 where id=$1`, [id, spec]);
	return { changed: next.length, retired: refused };
}

const lineOf = ({ turnId, label, problem }: Refused) =>
	`  ${turnId}「${label}」：${problem}`;

if (import.meta.main) {
	try {
		const { values } = parseArgs({
			options: { "drop-unsupported": { type: "boolean", default: false } },
		});
		const { changed, retired } = await withTransaction(async (client) => {
			const result = await upgradeSearchSpecs(client, {
				retire: values["drop-unsupported"],
			});
			await client.query(
				"alter table search_turn validate constraint search_turn_spec_canonical",
			);
			return result;
		});
		console.log(`已升级 ${changed} 次搜索的条件`);
		if (retired.length > 0)
			console.log(
				`停用了 ${retired.length} 条换不了的条件，名称仍留在搜索里：\n${retired.map(lineOf).join("\n")}`,
			);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	} finally {
		await pool.end();
	}
}
