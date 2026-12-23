import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import { NOT_A_VALUE, VOCAB_KEYS, type VocabKey } from "#/kernel/dimensions";
import { STRONG_ROUTES } from "#/kernel/experience";
import { columnOf, rankOf } from "#/kernel/search/catalog";
import type { NameField } from "#/kernel/search/condition-label";
import type { Vocabulary } from "#/kernel/search/intent";
import type { KeywordField } from "#/kernel/search/keywords";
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
import { catalogSchema } from "#/platform/db/catalog-schema";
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
 * 与正式检索读同一份说法。结果会发给查询理解：能写出来的只有任职记录、岗位与技能，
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
						join experience e on e.id = ep.experience_id and not e.unemployed
						where p.text ~* ${pattern}
					), said as (
						select h.id, count(distinct h.person_id)::int as people
						from hit h where h.route in (${ABILITY_ROUTES}) group by h.id
					), listed as (
						select p.text as name, s.people from said s join phrase p on p.id = s.id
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
					: sql`select ${PLACE_NAME[field]} as name, e.person_id from experience e
						where not e.unemployed and ${placeLike(field, [name])}`;
			const [people] = (
				await store.execute<{ n: number }>(sql`
				select count(distinct person_id)::int as n from (${matched}) m`)
			).rows;
			const shown = await store.execute<Matched>(sql`
				select name, count(distinct person_id)::int as people
				from (${matched}) m group by name
				order by people desc, name limit ${MAX_TO_SHOW}`);
			out.push({ query: name, people: people?.n ?? 0, values: shown.rows });
		}
		return out;
	});
}

export async function valuesOf(
	store: DbExecutor,
	relation: string,
	column: string,
	stream?: string,
): Promise<Matched[]> {
	const col = sql`t.${sql.identifier(column)}`;
	const rank = rankOf(relation, column);
	const value =
		columnOf(relation, column)?.type === "text[]"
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
		group by 1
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
	const contains = `%${escapeLike(q)}%`;
	const prefix = `${escapeLike(q)}%`;

	if (field === "what") {
		const { rows } = await store.execute<{ value: string }>(sql`
			select coalesce(t.canonical, p.text) as value,
				count(distinct e.person_id)::int as people,
				bool_or(p.text ilike ${prefix}) as lead
			from phrase p
			join experience_phrase ep on ep.phrase_id = p.id and ep.route in (${sql.join(
				SHORT_ROUTES.map((route) => sql`${route}`),
				sql`, `,
			)})
			join experience e on e.id = ep.experience_id and not e.unemployed
			left join term t on t.word = p.text
			where p.text ilike ${contains} and t.excluded is not true
			group by 1
			order by lead desc, people desc, value
			limit ${SUGGEST_MAX}`);
		// 实际检索按字面包含且扩展同义词，短语聚合人数与检索结果不一致，故不返回单条人数
		return rows.map((r) => ({ value: r.value, people: null }));
	}

	const source =
		field === "school"
			? sql`select school as value, person_id from person_card where school ilike ${contains}`
			: sql`select ${PLACE_NAME[field]} as value, e.person_id from experience e
				where not e.unemployed and ${PLACE_NAME[field]} ilike ${contains}`;
	const { rows } = await store.execute<{ value: string; people: number }>(sql`
		select value, count(distinct person_id)::int as people
		from (${source}) t
		where value <> ''
		group by value
		order by (value ilike ${prefix}) desc, people desc, value
		limit ${SUGGEST_MAX}`);
	return rows;
}
