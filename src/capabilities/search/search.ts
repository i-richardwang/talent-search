import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import { NOT_A_VALUE, VOCAB_KEYS, type VocabKey } from "#/kernel/dimensions";
import { STRONG_ROUTES } from "#/kernel/experience";
import { ORG_SEPARATOR } from "#/kernel/org";
import { columnOf, rankOf } from "#/kernel/search/catalog";
import type { NameField } from "#/kernel/search/condition-label";
import { MIN_TERM_LEN } from "#/kernel/search/fields";
import type { Vocabulary } from "#/kernel/search/intent";
import {
	KEYWORD_RULES,
	type KeywordField,
	parseKeyword,
} from "#/kernel/search/keywords";
import { ORDINAL_STREAM } from "#/kernel/search/ordinal";
import type { RosterView, SearchFilters } from "#/kernel/search/params";
import type { SearchSpec } from "#/kernel/search/query";
import type { SearchOutcome, Suggestion } from "#/kernel/search/result";
import type {
	Matched,
	NameFinding,
	PatternFinding,
} from "#/kernel/search/trace";
import { RESULT_PAGE } from "#/kernel/search/weights";
import { escapeLike } from "#/kernel/sql";
import { MAX_TERM_LEN } from "#/kernel/term";
import { BLIND_MIN_PEOPLE } from "#/kernel/trust-zones";
import { catalogExperience, catalogSchema } from "#/platform/db/catalog-schema";
import { SHORT_ROUTES } from "#/platform/db/schema";
import {
	type DbExecutor,
	type Scope,
	withCorpusSnapshot,
} from "#/platform/db/snapshot";
import { anyLike, execute, placeLike } from "./execute";
import { matching } from "./phrases";

type Place = "company" | "department";

const PLACE_NAME: Record<Place, SQL> = {
	company: sql`e.company`,
	department: sql`e.department`,
};

const MAX_TO_SHOW = 8;

const MAX_FOUND = 40;

const ABILITY_ROUTES = sql.join(
	STRONG_ROUTES.map((route) => sql`${route}`),
	sql`, `,
);

type Tested = Omit<PatternFinding, "pattern" | "problem">;

/**
 * 与正式检索读同一份说法。结果会发给查询理解：能写出来的只有几个人都写过的任职记录、岗位与技能，
 * 简历原文、部门与公司只报人数。
 */
export async function findPhrases(
	scope: Scope,
	patterns: readonly string[],
): Promise<PatternFinding[]> {
	return withCorpusSnapshot(scope, async (store) => {
		const out: PatternFinding[] = [];
		for (const pattern of new Set(patterns)) {
			const found = await matching(store, async () => {
				await store.execute(sql`select '' ~* ${pattern}`);
				const { rows } = await store.execute<Tested>(sql`
					with hit as materialized (
						select p.id, ep.route, e.person_id
						from phrase p
						join experience_phrase ep on ep.phrase_id = p.id
						join ${catalogExperience()} e on e.id = ep.experience_id
						where p.text ~* ${pattern}
					), said as (
						select h.id, count(distinct h.person_id)::int as people
						from hit h where h.route in (${ABILITY_ROUTES}) group by h.id
					), listed as (
						select p.text as name, s.people from said s join phrase p on p.id = s.id
						where s.people >= ${BLIND_MIN_PEOPLE}
						order by s.people desc, p.text limit ${MAX_FOUND}
					)
					select (select count(*)::int from said) as phrases,
						(select coalesce(json_agg(l order by l.people desc, l.name), '[]') from listed l) as top,
						count(distinct person_id) filter (where route in (${ABILITY_ROUTES}))::int as people,
						count(distinct person_id) filter (where route = 'description')::int as "descriptionPeople",
						count(distinct person_id) filter (where route in ('department', 'company'))::int as "placePeople"
					from hit`);
				return rows[0];
			});
			out.push(
				"problem" in found || !found.value
					? {
							pattern,
							phrases: 0,
							people: 0,
							descriptionPeople: 0,
							placePeople: 0,
							top: [],
							problem: "problem" in found ? found.problem : null,
						}
					: { pattern, ...found.value, problem: null },
			);
		}
		return out;
	});
}

/** 结果会发给查询理解：名称只列几个人都写过的，人数照全部算。 */
export async function lookupNames(
	scope: Scope,
	field: NameField,
	names: string[],
	byEducationStage = false,
): Promise<NameFinding[]> {
	const schoolRelation = byEducationStage
		? sql`${sql.identifier(catalogSchema())}.education`
		: sql`person_card`;
	const asked = [...new Set(names)];
	return withCorpusSnapshot(scope, async (store) => {
		const out: NameFinding[] = [];
		for (const name of asked) {
			const matched =
				field === "school"
					? sql`select p.school as name, p.person_id from ${schoolRelation} p
						where ${anyLike([name], [sql`p.school`])}`
					: sql`select ${PLACE_NAME[field]} as name, e.person_id from ${catalogExperience()} e
						where ${placeLike(field, [name])}`;
			const [people] = (
				await store.execute<{ n: number }>(sql`
				select count(distinct person_id)::int as n from (${matched}) m`)
			).rows;
			const shown = await store.execute<Matched>(sql`
				select name, count(distinct person_id)::int as people
				from (${matched}) m where name is not null group by name
				having count(distinct person_id) >= ${BLIND_MIN_PEOPLE}
				order by people desc, name limit ${MAX_TO_SHOW}`);
			out.push({ query: name, people: people?.n ?? 0, values: shown.rows });
		}
		return out;
	});
}

const ORDINAL_SCALE: Readonly<Record<string, string>> = {
	"person.level_band": ORDINAL_STREAM.level,
	"person.education": ORDINAL_STREAM.education,
	"education.education": ORDINAL_STREAM.education,
};

/**
 * 枚举一列的取值与人数，结果供查询理解使用（blind 区）。
 * 只有系统封闭字典或经 scale 核验的有序档位可单人列出；来源自由填写的列须满足 BLIND_MIN_PEOPLE。
 */
export async function valuesOf(
	store: DbExecutor,
	relation: string,
	column: string,
	stream?: string,
): Promise<Matched[]> {
	const declared = columnOf(relation, column);
	const col = sql`t.${sql.identifier(column)}`;
	const rank = rankOf(relation, column);
	const scaleStream =
		declared?.values === "ordinal"
			? (stream ?? ORDINAL_SCALE[`${relation}.${column}`])
			: undefined;
	const closed =
		declared?.values === "closed" ||
		(declared?.values === "ordinal" && Boolean(scaleStream));
	const value =
		declared?.type === "text[]"
			? sql`unnest(${col})`
			: sql`(values (${col}::text))`;
	const { rows } = await store.execute<Matched>(sql`
		select v.name, count(distinct t.person_id)::int as people
		from ${sql.identifier(catalogSchema())}.${sql.identifier(relation)} t
		cross join lateral ${value} as v(name)
		where v.name is not null and v.name not in (${sql.join(
			["", ...NOT_A_VALUE].map((v) => sql`${v}`),
			sql`, `,
		)}) ${stream ? sql`and t.stream = ${stream}` : sql``}
		${
			scaleStream
				? sql`and exists (select from ${sql.identifier(catalogSchema())}.scale s where s.stream = ${scaleStream} and s.value = v.name)`
				: sql``
		}
		group by 1
		${closed ? sql`` : sql`having count(distinct t.person_id) >= ${BLIND_MIN_PEOPLE}`}
		order by ${rank ? sql`min(t.${sql.identifier(rank)}), ` : sql``}people desc, name`);
	return rows;
}

const VOCAB_COLUMN: Record<
	VocabKey,
	{ relation: "person" | "experience"; column: string }
> = {
	companyTag: { relation: "experience", column: "company_tag" },
	level: { relation: "person", column: "level_band" },
	recruitment: { relation: "person", column: "recruitment" },
	education: { relation: "person", column: "education" },
	schoolTier: { relation: "person", column: "school_tier" },
	overseas: { relation: "person", column: "overseas" },
};

export async function vocabulary(scope: Scope): Promise<Vocabulary> {
	return withCorpusSnapshot(scope, async (store) => {
		const vocab = {} as { [K in VocabKey]: Matched[] };
		for (const key of VOCAB_KEYS) {
			const { relation, column } = VOCAB_COLUMN[key];
			vocab[key] = await valuesOf(store, relation, column);
		}
		return vocab;
	});
}

export function search(
	spec: SearchSpec,
	rootTurnId: string | null,
	filters: SearchFilters = {},
	limit: number = RESULT_PAGE,
	view: RosterView = "roster",
): Promise<SearchOutcome> {
	return execute(spec, rootTurnId, filters, limit, view);
}

/** 不建搜索链的即时检索，按账号数据范围读取。 */
export function searchAs(
	account: string,
	spec: SearchSpec,
	filters: SearchFilters = {},
	limit: number = RESULT_PAGE,
): Promise<SearchOutcome> {
	return execute(spec, null, filters, limit, "roster", { account });
}

const SUGGEST_MAX = 8;
/** 写经历词时顺带给出的行业、部门与公司，每类几条。 */
const SUGGEST_BESIDE = 2;
const PLACE_FIELDS = ["industry", "department", "company"] as const;

export async function suggest(
	scope: Scope,
	field: KeywordField,
	needle: string,
): Promise<Suggestion[]> {
	const q = needle.trim();
	if (!q) return [];
	return withCorpusSnapshot(scope, (store) => suggestIn(store, field, q));
}

async function suggestIn(
	store: DbExecutor,
	field: KeywordField,
	q: string,
): Promise<Suggestion[]> {
	if (field !== "what") return namesLike(store, field, q, SUGGEST_MAX);
	const out = await abilitiesLike(store, q);
	for (const beside of PLACE_FIELDS)
		out.push(...(await namesLike(store, beside, q, SUGGEST_BESIDE)));
	return out;
}

/** 太短或太长、选了也加不进去的说法不给。 */
async function abilitiesLike(
	store: DbExecutor,
	q: string,
): Promise<Suggestion[]> {
	const { rows } = await store.execute<{ value: string }>(sql`
		select coalesce(t.canonical, p.text) as value,
			count(distinct e.person_id)::int as people,
			bool_or(p.text ilike ${`${escapeLike(q)}%`}) as lead
		from phrase p
		join experience_phrase ep on ep.phrase_id = p.id and ep.route in (${sql.join(
			SHORT_ROUTES.map((route) => sql`${route}`),
			sql`, `,
		)})
		join ${catalogExperience()} e on e.id = ep.experience_id
		left join term t on t.word = p.text
		where length(coalesce(t.canonical, p.text)) between ${MIN_TERM_LEN} and ${MAX_TERM_LEN}
			and p.text ilike ${`%${escapeLike(q)}%`} and t.excluded is not true
		group by 1
		order by lead desc, people desc, value
		limit ${SUGGEST_MAX}`);
	// 实际检索按字面包含且扩展同义词，短语聚合人数与检索结果不一致，故不返回单条人数；
	// SQL length 按字符计数，最终再用 parseKeyword 按 JS 长度与词面规则把关。
	return rows
		.filter((r) => parseKeyword("what", r.value) !== undefined)
		.map((r) => ({ field: "what", value: r.value, people: null }));
}

/** 名字里含这几个字的取值，(value, person_id) 逐人列出。 */
async function namedRows(
	store: DbExecutor,
	field: Exclude<KeywordField, "what">,
	contains: string,
): Promise<SQL | null> {
	if (field === "school")
		return sql`select school as value, person_id from person_card where school ilike ${contains}`;
	if (field === "company")
		return sql`select e.company as value, e.person_id from ${catalogExperience()} e
			where e.company ilike ${contains}`;
	// 部门条件按整条路径找，上级部门也要给得出来，人数含它下面的各级
	if (field === "department")
		return sql`select unit.name as value, e.person_id from ${catalogExperience()} e
			cross join lateral unnest(string_to_array(e.department_path, ${ORG_SEPARATOR}) || e.department) unit(name)
			where unit.name ilike ${contains}
				and (e.department ilike ${contains} or e.department_path ilike ${contains})`;
	const { rows } = await store.execute<{ name: string }>(
		sql`select name from industry where name ilike ${contains}`,
	);
	if (rows.length === 0) return null;
	const names = sql.param(rows.map((r) => r.name));
	return sql`select main.name as value, e.person_id
		from ${catalogExperience()} e
		cross join lateral unnest(e.main_industries) main(name)
		where e.main_industries && ${names}::text[] and main.name = any(${names}::text[])`;
}

async function namesLike(
	store: DbExecutor,
	field: Exclude<KeywordField, "what">,
	q: string,
	limit: number,
): Promise<Suggestion[]> {
	const rows = await namedRows(store, field, `%${escapeLike(q)}%`);
	if (!rows) return [];
	const found = await store.execute<{ value: string; people: number }>(sql`
		select value, count(distinct person_id)::int as people
		from (${rows}) t
		where length(value) between 1 and ${KEYWORD_RULES[field].max}
		group by value
		order by (lower(value) = lower(${q})) desc, (value ilike ${`${escapeLike(q)}%`}) desc,
			people desc, value
		limit ${limit}`);
	// 公司、部门与学校按包含检索，选了「某某」也会找到「某某集团」的人，这里的人数对不上；行业按整名找才对得上。
	return found.rows
		.filter((r) => parseKeyword(field, r.value) !== undefined)
		.map(({ value, people }) => ({
			field,
			value,
			people: field === "industry" ? people : null,
		}));
}
