import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import { NOT_A_VALUE, VOCAB_KEYS, type VocabKey } from "#/kernel/dimensions";
import { queryOfSpec } from "#/kernel/search/compile";
import type { NameField } from "#/kernel/search/condition-label";
import type { Vocabulary } from "#/kernel/search/intent";
import type { KeywordField } from "#/kernel/search/keywords";
import type { SearchFilters } from "#/kernel/search/params";
import type { SearchOutcome, Suggestion } from "#/kernel/search/result";
import type { SearchSpec } from "#/kernel/search/spec";
import type {
	Matched,
	NameFinding,
	PatternFinding,
} from "#/kernel/search/trace";
import { RESULT_PAGE } from "#/kernel/search/weights";
import { escapeLike } from "#/kernel/sql";
import { columnOf, rankOf } from "#/platform/db/catalog";
import { catalogSchema } from "#/platform/db/catalog-schema";
import { SHORT_ROUTES } from "#/platform/db/schema";
import {
	type DbExecutor,
	type Scope,
	withCorpusSnapshot,
} from "#/platform/db/snapshot";
import { anyLike, execute, placeLike } from "./execute";
import { DESCRIPTION_ELIGIBLE, matching } from "./phrases";

type Place = "company" | "department";

const PLACE_NAME: Record<Place, SQL> = {
	company: sql`e.company`,
	department: sql`e.department`,
};

const MAX_TO_SHOW = 8;

const MAX_FOUND = 40;

export async function findPhrases(
	scope: Scope,
	patterns: readonly string[],
): Promise<PatternFinding[]> {
	return withCorpusSnapshot(scope, async (store) => {
		const out: PatternFinding[] = [];
		for (const pattern of new Set(patterns)) {
			const found = await matching(store, async () => {
				await store.execute(sql`select '' ~* ${pattern}`);
				return store.execute<{ name: string | null; people: number }>(sql`
					select p.text as name, count(distinct e.person_id)::int as people
					from phrase p
					join experience_phrase ep on ep.phrase_id = p.id and ep.route <> 'description'
					join experience e on e.id = ep.experience_id and not e.unemployed
					where p.text ~* ${pattern}
					group by grouping sets ((p.text), ())
					order by people desc, p.text`);
			});
			if ("problem" in found) {
				out.push({
					pattern,
					phrases: 0,
					people: 0,
					descriptionPeople: null,
					top: [],
					problem: found.problem,
				});
				continue;
			}
			const description = await matching(store, () =>
				store.execute<{ people: number }>(sql`
					select count(distinct e.person_id)::int as people from experience e
					where ${DESCRIPTION_ELIGIBLE} and e.description ~* ${pattern}`),
			);
			const top = found.value.rows.flatMap(({ name, people }) =>
				name === null ? [] : [{ name, people }],
			);
			out.push({
				pattern,
				phrases: top.length,
				people: found.value.rows.find((row) => row.name === null)?.people ?? 0,
				descriptionPeople:
					"value" in description
						? (description.value.rows[0]?.people ?? 0)
						: null,
				top: top.slice(0, MAX_FOUND),
				problem: null,
			});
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
): Promise<SearchOutcome> {
	return execute(queryOfSpec(spec), rootTurnId, filters, limit);
}

/** 不建搜索链的即时检索，按账号数据范围读取。 */
export function searchAs(
	account: string,
	spec: SearchSpec,
	filters: SearchFilters = {},
	limit: number = RESULT_PAGE,
): Promise<SearchOutcome> {
	return execute(queryOfSpec(spec), null, filters, limit, { account });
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
