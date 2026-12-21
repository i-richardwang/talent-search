import "@tanstack/react-start/server-only";
import { inArray, type SQL, sql } from "drizzle-orm";
import type { DimSource } from "#/kernel/dimensions";
import type { Engagement } from "#/kernel/engagement";
import { DomainError } from "#/kernel/errors";
import type { Route } from "#/kernel/experience";
import { dots } from "#/kernel/format";
import type { ModuleId } from "#/kernel/modules";
import {
	type EmptyReason,
	emptyReason,
	inactiveReason,
	type Overflow,
} from "#/kernel/search/empty";
import type { SearchFilters } from "#/kernel/search/params";
import {
	type Query,
	type QueryCondition,
	type Roles,
	rolesOf,
	seeks,
	type Veto,
} from "#/kernel/search/query";
import {
	type Evidence,
	emptyFacets,
	type Facets,
	type RankedResult,
	type ResultPerson,
	type SearchOutcome,
} from "#/kernel/search/result";
import {
	aggregatePersonVerification,
	type SegmentVerdict,
} from "#/kernel/search/verification";
import {
	ENGAGEMENT_FACTOR,
	FACT_MAX,
	RESULT_PAGE,
} from "#/kernel/search/weights";
import { escapeLike } from "#/kernel/sql";
import {
	compileWhere,
	restricted,
	sandboxProblem,
	shareTemp,
} from "#/platform/db/sandbox";
import { experience, personCard } from "#/platform/db/schema";
import {
	chainScope,
	type DbExecutor,
	type Scope,
	withCorpusSnapshot,
} from "#/platform/db/snapshot";
import { enabledModules } from "#/platform/runtime/deployment";
import {
	descriptionMatches,
	type MatchedPhrases,
	matchedPhrasesIn,
} from "./phrases";
import { type Fact, type PopulationFact, pageEvidence, rank } from "./rank";
import { criterionKey, rubricVersion, verdictKeySql } from "./verdict";

type Compiled = { condition: QueryCondition; where: SQL };

class InvalidQueryError extends DomainError {
	override name = "InvalidQueryError";
}

export function compileCondition(c: QueryCondition) {
	return compileWhere(
		c.where,
		c.params ?? {},
		c.from === "person"
			? { from: "person" }
			: { from: "experience", seeks: seeks(c) },
	);
}

async function compiledOf(
	c: QueryCondition,
): Promise<
	| { ok: true; compiled: Compiled }
	| { ok: false; problem: string; disabledModule?: ModuleId }
> {
	const result = await compileCondition(c);
	return result.ok
		? { ok: true, compiled: { condition: c, where: result.sql } }
		: result;
}

export function anyLike(
	names: readonly string[],
	columns: readonly SQL[],
): SQL {
	return sql`(${sql.join(
		names.flatMap((name) =>
			columns.map((column) => sql`${column} ilike ${`%${escapeLike(name)}%`}`),
		),
		sql` or `,
	)})`;
}

export function placeLike(
	field: "company" | "department",
	names: readonly string[],
): SQL {
	return anyLike(
		names,
		field === "company"
			? [sql`e.company`]
			: [sql`e.department`, sql`e.department_path`],
	);
}

function noOne(): { results: []; facets: Facets; total: number } {
	return { results: [], facets: emptyFacets(), total: 0 };
}

const RESULT_COLUMNS = {
	personId: personCard.personId,
	empId: personCard.empId,
	talentType: personCard.talentType,
	touchIntent: personCard.touchIntent,
	ownerId: personCard.ownerId,
	ownerName: personCard.ownerName,
	ownerProtected: personCard.ownerProtected,
	lastTouchedAt: personCard.lastTouchedAt,
	nextFollowUpAt: personCard.nextFollowUpAt,
	recentCompany: personCard.recentCompany,
	recentTitle: personCard.recentTitle,
	name: personCard.name,
	curDept: personCard.curDept,
	curTitle: personCard.curTitle,
	curLevel: personCard.curLevel,
} satisfies Record<keyof ResultPerson, unknown>;

/** 按事实行数贪心取超限贡献主张，返回前恢复原查询顺序以对齐界面 chip。 */
export function overflowContributors(
	counts: readonly { claim: number; facts: number }[],
	limit: number,
): number[] {
	let remaining = counts.reduce((sum, c) => sum + c.facts, 0);
	if (remaining <= limit) return [];
	const selected: number[] = [];
	for (const count of counts.toSorted(
		(a, b) => b.facts - a.facts || a.claim - b.claim,
	)) {
		selected.push(count.claim);
		remaining -= count.facts;
		if (remaining <= limit) break;
	}
	return selected.sort((a, b) => a - b);
}

const FACT_COLUMNS: Record<keyof DimSource, SQL> = {
	talentType: sql`p.talent_type`,
	touchIntent: sql`p.touch_intent`,
	touchRecency: sql`case
		when p.touch_intent is null then null
		when p.last_touched_at is null then '从未联系'
		when p.last_touched_at >= current_date - 30 then '30天内联系'
		when p.last_touched_at > current_date - interval '6 months' then '1–6个月'
		else '半年以上未联系' end`,
	months: sql`e.months`,
	seqL1: sql`e.seq_l1`,
	seqL2: sql`e.seq_l2`,
	kind: sql`e.kind`,
	experienceType: sql`e.experience_type`,
	companyTag: sql`e.company_tag`,
	mainIndustries: sql`coalesce(e.main_industries, '{}')`,
	skills: sql`coalesce(e.skills, '{}')`,
	level: sql`coalesce(p.level_band, '')`,
	levelRank: sql`p.level_rank`,
	recruitment: sql`coalesce(p.recruitment, '')`,
	education: sql`coalesce(p.education, '')`,
	educationRank: sql`p.education_rank`,
	schoolTier: sql`coalesce(p.school_tier, '')`,
	overseas: sql`p.overseas`,
};

const factSelect = sql.join(
	Object.entries(FACT_COLUMNS).map(
		(entry) => sql`${entry[1]} as "${sql.raw(entry[0])}"`,
	),
	sql`, `,
);

function whereAll(conds: readonly SQL[]): SQL {
	return conds.length > 0
		? sql`where ${sql.join([...conds], sql` and `)}`
		: sql``;
}

/** 构造 hit；cond、verdict、phrase_id 仅供执行外壳使用，不向模型 where 暴露（见 catalog.ts 的 HIT）。 */
async function hitSelection(
	store: DbExecutor,
	conditions: readonly QueryCondition[],
	matched: ReadonlyMap<number, MatchedPhrases>,
	personIds?: readonly string[],
): Promise<SQL> {
	const edges: { cond: number; phraseId: number }[] = [];
	const whole: number[] = [];
	const description = await descriptionMatches(
		store,
		[...matched].flatMap(([cond, phrases]) => {
			const seek = conditions[cond]?.seek;
			return seek?.criterion && "phraseIds" in phrases ? seek.patterns : [];
		}),
		personIds,
	);
	const rawHits: { cond: number; id: number }[] = [];
	const criteria: { cond: number; key: string | null }[] = [];
	for (const [cond, phrases] of matched) {
		const seek = conditions[cond]?.seek;
		if (!seek || !("phraseIds" in phrases)) continue;
		criteria.push({
			cond,
			key: seek.criterion ? criterionKey(seek.criterion) : null,
		});
		if (seek.patterns.length === 0) whole.push(cond);
		for (const phraseId of phrases.phraseIds) edges.push({ cond, phraseId });
		if (seek.criterion) {
			const ids = new Set(
				seek.patterns.flatMap((pattern) => description.get(pattern) ?? []),
			);
			for (const id of ids) rawHits.push({ cond, id });
		}
	}
	const segments = personIds ? sql`requested` : sql`experience`;
	return sql`
		with ${
			personIds
				? sql`requested as (
			select e.id, e.person_id, e.kind, e.unemployed, e.content_key,
				e.extract_applied, e.seq_inferred_l1, e.seq_inferred_l2
			from experience e where e.person_id = any(${sql.param(personIds)}::text[])
		),`
				: sql``
		}
		primary_hits as (
			select q.cond, ep.experience_id, ep.route::text as route,
				case when ep.route = 'skill' then ph.text end as phrase,
				ep.phrase_id, ep.engagement::text as engagement
			from unnest(
				${sql.param(edges.map((r) => r.cond))}::int[],
				${sql.param(edges.map((r) => r.phraseId))}::int[]
			) as q(cond, phrase_id)
			join experience_phrase ep on ep.phrase_id = q.phrase_id
			join phrase ph on ph.id = ep.phrase_id
			${personIds ? sql`join requested e on e.id = ep.experience_id` : sql``}
			union all
			select w.cond, e.id,
				case e.kind when 'internal' then 'role' else 'title' end,
				null::text, null::int, null::text
			from unnest(${sql.param(whole)}::int[]) as w(cond)
			cross join ${segments} e
		), caught as (
			select * from primary_hits
			${
				rawHits.length
					? sql`
				union all
				select f.cond, f.id, 'description', null::text, null::int, null::text
				from unnest(
					${sql.param(rawHits.map((r) => r.cond))}::int[],
					${sql.param(rawHits.map((r) => r.id))}::int[]
				) as f(cond, id)
				where not exists (
					select 1 from primary_hits p where p.cond = f.cond and p.experience_id = f.id)
			`
					: sql``
			}
		)
		select k.cond, e.id as experience_id, e.person_id, k.route,
			v.output ->> 'verdict' as verdict, v.output ->> 'quote' as quote,
			v.output ->> 'reason' as reason, (v.output ->> 'score')::int as match_score,
			k.phrase, k.phrase_id, k.engagement
		from caught k
		join unnest(
			${sql.param(criteria.map((c) => c.cond))}::int[],
			${sql.param(criteria.map((c) => c.key))}::text[]
		) as c(cond, criterion_key) on c.cond = k.cond
		join ${segments} e on e.id = k.experience_id
		left join conclusion v
			on v.kind = 'assess' and v.fn_version = ${rubricVersion()}
			and v.input_key = ${verdictKeySql(sql`c.criterion_key`)}
		where not e.unemployed`;
}

function segmentsOf(c: Compiled, index: number): SQL {
	return seeks(c.condition)
		? sql`experience e join hit h on h.experience_id = e.id and h.cond = ${index}`
		: sql`experience e`;
}

class Shell {
	private readonly index: Map<QueryCondition, number>;
	private readonly all: readonly (Compiled | null)[];

	constructor(query: Query, all: readonly (Compiled | null)[]) {
		this.index = new Map(query.conditions.map((c, i) => [c, i]));
		this.all = all;
	}

	at(c: QueryCondition): number {
		return this.index.get(c) as number;
	}

	compiled(i: number): Compiled {
		const c = this.all[i];
		if (!c) throw new Error(`第 ${i} 条条件没有编译`);
		return c;
	}

	gate(i: number): SQL {
		const c = this.compiled(i);
		const { condition } = c;
		if (condition.from === "person") return c.where;
		const own = sql`e.person_id = p.person_id`;
		if (condition.mode === "exclude")
			return sql`not exists (select 1 from ${segmentsOf(c, i)} ${whereAll([own, c.where])})`;
		const where = whereAll([own, c.where]);
		return condition.minMonths
			? sql`(select coalesce(sum(e.months), 0) from experience e ${where}) >= ${condition.minMonths}`
			: sql`exists (select 1 from experience e ${where})`;
	}

	view(filters: Pick<SearchFilters, "company" | "department" | "school">) {
		const segment = (
			field: "company" | "department",
			names: readonly string[],
		) =>
			sql`exists (select 1 from experience e ${whereAll([
				sql`e.person_id = p.person_id`,
				placeLike(field, names),
			])})`;
		const out: SQL[] = [];
		if (filters.company?.length) out.push(segment("company", filters.company));
		if (filters.department?.length)
			out.push(segment("department", filters.department));
		if (filters.school?.length)
			out.push(anyLike(filters.school, [sql`p.school`]));
		return out;
	}

	/** 每段取投入度最高并优先采用短语命中，并在 FACT_MAX 计数前完成去重。 */
	facts(i: number, person: readonly SQL[]): SQL {
		const c = this.compiled(i);
		const engagement = sql`case when h.route = 'skill' then
			case h.engagement ${sql.join(
				Object.entries(ENGAGEMENT_FACTOR).map(
					([engagement, factor]) =>
						sql`when ${engagement} then ${factor}::double precision`,
				),
				sql` `,
			)} else ${ENGAGEMENT_FACTOR.做过}::double precision end
			else 1 end`;
		return sql`
			select distinct on (e.id) ${i}::int as cond, h.route,
				h.verdict, h.quote, h.reason, h.match_score as "matchScore", h.phrase, h.engagement, e.id, e.person_id,
				to_char(e.end_date, 'YYYY-MM-DD') as end_date, ${factSelect}
			from ${segmentsOf(c, i)}
			join person p on p.person_id = e.person_id
			${whereAll([c.where, ...person])}
			order by e.id, ${engagement} desc,
				(h.route = 'description'), h.route, h.phrase_id`;
	}
}

type FactRow = {
	cond: number;
	id: number;
	route: Route;
	verdict: Fact["verdict"];
	quote: string | null;
	reason: string | null;
	matchScore: Fact["matchScore"];
	phrase: string | null;
	engagement: Engagement | null;
	person_id: string;
	end_date: string | null;
} & Pick<Fact, keyof DimSource>;

type FactLoad =
	| { kind: "loaded"; facts: Fact[] }
	| { kind: "overflow"; claims: number[] };

/** 此处不应用分面维度筛选，以便在内存中为各维独立计算分面计数。 */
async function fetchFacts(
	store: DbExecutor,
	shell: Shell,
	claims: readonly number[],
	person: readonly SQL[],
): Promise<FactLoad> {
	if (claims.length === 0) return { kind: "loaded", facts: [] };
	const facts = sql.join(
		claims.map((index) => sql`(${shell.facts(index, person)})`),
		sql` union all `,
	);
	const rows = await store.execute<FactRow>(sql`
		select * from (${facts}) facts limit ${FACT_MAX + 1}`);
	const position = new Map(claims.map((index, at) => [index, at]));
	if (rows.rows.length > FACT_MAX) {
		const counts = await store.execute<{ cond: number; facts: number }>(sql`
			select cond, count(*)::int as facts from (${facts}) facts
			group by cond`);
		return {
			kind: "overflow",
			claims: overflowContributors(
				counts.rows.map((r) => ({
					claim: position.get(r.cond) as number,
					facts: r.facts,
				})),
				FACT_MAX,
			),
		};
	}
	const loaded = rows.rows.map(({ person_id, cond, end_date, ...dims }) => {
		const claim = position.get(cond);
		if (claim === undefined) throw new Error("条件编号无效");
		return { ...dims, personId: person_id, claim, endDate: end_date };
	});
	return { kind: "loaded", facts: loaded };
}

type PopulationRow = { person_id: string } & DimSource;

async function fetchPopulation(
	store: DbExecutor,
	person: readonly SQL[],
): Promise<PopulationFact[] | null> {
	const rows = await store.execute<PopulationRow>(sql`
		select p.person_id, ${factSelect}
		from person p left join experience e on e.person_id = p.person_id
		${whereAll(person)}
		order by p.person_id, e.id limit ${FACT_MAX + 1}`);
	if (rows.rows.length > FACT_MAX) return null;
	return rows.rows.map(({ person_id, ...dims }) => ({
		...dims,
		personId: person_id,
	}));
}

/** 用数组参数单次评估全部加分门槛，避免参数数量随人数膨胀。 */
async function fetchPreferred(
	store: DbExecutor,
	shell: Shell,
	prefer: readonly number[],
	personIds: Iterable<string>,
): Promise<Set<string>[]> {
	const sets = prefer.map(() => new Set<string>());
	const ids = [...new Set(personIds)];
	if (prefer.length === 0 || ids.length === 0) return sets;
	const met = prefer.map((i) => sql`coalesce(${shell.gate(i)}, false)`);
	const rows = await store.execute<{ person_id: string; met: boolean[] }>(sql`
		select p.person_id, array[${sql.join(met, sql`, `)}] as met from person p
		where p.person_id = any(${sql.param(ids)}::text[])`);
	for (const row of rows.rows)
		row.met.forEach((yes, i) => {
			if (yes) sets[i]?.add(row.person_id);
		});
	return sets;
}

/** 只读已有结论给排序用：踩中与否不改变谁在名单上。 */
async function fetchVetoed(
	store: DbExecutor,
	shell: Shell,
	vetoes: readonly Veto[],
	personIds: Iterable<string>,
): Promise<Set<string>> {
	const ids = [...new Set(personIds)];
	if (vetoes.length === 0 || ids.length === 0) return new Set();
	const parts = vetoes.map((veto) => {
		const i = shell.at(veto);
		const c = shell.compiled(i);
		return sql`
			select e.person_id from ${segmentsOf(c, i)}
			join person p on p.person_id = e.person_id
			${whereAll([
				c.where,
				sql`h.verdict = 'fit'`,
				sql`p.person_id = any(${sql.param(ids)}::text[])`,
			])}`;
	});
	const { rows } = await store.execute<{ person_id: string }>(
		sql.join(parts, sql` union `),
	);
	return new Set(rows.map((row) => row.person_id));
}

type Recalled = Pick<
	Fact,
	"personId" | "id" | "verdict" | "quote" | "reason" | "matchScore"
> & { conditionId: string };

function criteria(query: Query) {
	return query.conditions.filter((c) => !c.off && c.seek?.criterion);
}

async function recall(
	store: DbExecutor,
	shell: Shell,
	conditions: readonly QueryCondition[],
	ids: readonly string[],
) {
	if (!ids.length || !conditions.length) return [];
	const parts = conditions.map((condition) => {
		const i = shell.at(condition);
		const c = shell.compiled(i);
		return sql`
			select distinct ${condition.id}::text as "conditionId", e.person_id as "personId",
				e.id, h.verdict, h.quote, h.reason, h.match_score as "matchScore"
			from ${segmentsOf(c, i)}
			join person p on p.person_id = e.person_id
			${whereAll([c.where, sql`p.person_id = any(${sql.param(ids)}::text[])`])}`;
	});
	return restricted(
		store,
		async () =>
			(
				await store.execute<Recalled>(
					sql`${sql.join(parts, sql` union all `)} order by id`,
				)
			).rows,
	);
}

function claimInputs(conditions: QueryCondition[], rows: Recalled[]) {
	const groups = Map.groupBy(rows, (r) => r.conditionId);
	return conditions.map(({ id, mode, label, seek }) => ({
		conditionId: id,
		mode,
		label,
		criterion: seek?.criterion ?? "",
		segments: (groups.get(id) ?? [])
			.toSorted((a, b) => a.id - b.id)
			.map(({ id, verdict, matchScore, quote, reason }) => ({
				experienceId: id,
				result: verdict
					? ({
							verdict,
							score: matchScore,
							quote,
							reason,
						} satisfies SegmentVerdict)
					: null,
			})),
	}));
}

/**
 * 核验输入与名单证据同源：主张只取通过筛选后仍计入依据的段；
 * 排除项说的是人，这个人命中的每一段都要看，不随维度筛选收窄。
 */
async function verificationClaims(
	store: DbExecutor,
	shell: Shell,
	query: Query,
	{ claims, vetoes }: Roles,
	kept: ReadonlyMap<string, Fact[]>,
	personIds: readonly string[],
) {
	const conditions = criteria(query);
	const rows = await recall(store, shell, vetoes, personIds);
	for (const facts of kept.values())
		for (const fact of facts) {
			const claim = claims[fact.claim];
			if (claim?.seek.criterion) rows.push({ ...fact, conditionId: claim.id });
		}
	const byPerson = Map.groupBy(rows, (r) => r.personId);
	return new Map(
		personIds.map((id) => [
			id,
			claimInputs(conditions, byPerson.get(id) ?? []),
		]),
	);
}

/** 只返回在同一快照与筛选下确属这次搜索名单的人；其余编号不出现在结果里。 */
export async function verificationInputs(
	store: DbExecutor,
	query: Query,
	filters: SearchFilters,
	ids: readonly string[],
) {
	const roles = rolesOf(query);
	return preparedIn(
		store,
		query,
		async (store, ready, problems) => {
			if (problems.some(Boolean)) throw new InvalidQueryError("搜索条件不可用");
			const shell = new Shell(query, ready);
			const found = await restricted(store, () =>
				evaluate(store, shell, roles, filters, ids),
			);
			if (found.kind !== "ranked")
				throw new DomainError("候选人的经历超过搜索上限");
			const listed = found.ranked.ranked.map((row) => row.personId);
			const kept = pageEvidence(
				found.facts,
				roles.claims,
				filters,
				new Set(listed),
			);
			const claims = await verificationClaims(
				store,
				shell,
				query,
				roles,
				kept,
				listed,
			);
			return [...claims].map(([personId, claims]) => ({ personId, claims }));
		},
		ids,
	);
}

/** scope 缺省按搜索链发起人读取；不落搜索链的即时检索须显式传账号范围。 */
export async function execute(
	query: Query,
	rootTurnId: string | null,
	filters: SearchFilters = {},
	limit: number = RESULT_PAGE,
	scope?: Scope,
): Promise<SearchOutcome> {
	const roles = rolesOf(query);
	const { claims } = roles;
	const verifiable = criteria(query).length > 0;
	return prepared(
		query,
		rootTurnId,
		async (store, ready, problems) => {
			for (const [i, problem] of problems.entries())
				if (problem && !problem.disabledModule)
					throw new InvalidQueryError(
						`条件「${query.conditions[i]?.label}」不能执行：${problem.text}`,
					);
			const disabledIds = query.conditions
				.filter((_, i) => Boolean(problems[i]?.disabledModule))
				.map((c) => c.id);
			if (disabledIds.length > 0)
				return {
					order: "evidence" as const,
					verifiable,
					claims,
					...noOne(),
					empty: {
						kind: "disabledConditions" as const,
						ids: disabledIds,
					},
				};
			if (active(roles) === 0)
				return {
					order: "evidence" as const,
					verifiable,
					claims,
					...noOne(),
					empty: inactiveReason(query),
				};
			const shell = new Shell(query, ready);
			const found = await restricted(store, () =>
				evaluate(store, shell, roles, filters),
			);
			if (found.kind === "overflowEvidence")
				return {
					order: "evidence",
					verifiable,
					claims,
					...noOne(),
					empty: found,
				};
			if (found.kind === "overflowPopulation")
				return {
					...(claims.length > 0
						? { order: "evidence" as const, verifiable, claims }
						: { order: "person" as const, claims: [] as [] }),
					...noOne(),
					empty: found,
				};
			const empty = await emptyReason({
				filters,
				total: found.ranked.total,
				nobody: () => nobodyOf(store, ready, query),
			});
			return present(store, found, query, roles, filters, limit, empty, shell);
		},
		scope,
	);
}

async function nobodyOf(
	store: DbExecutor,
	ready: readonly (Compiled | null)[],
	query: Query,
): Promise<string[]> {
	const musts = ready.map((one, i) =>
		query.conditions[i]?.mode === "must" ? one : null,
	);
	const counts = await eachSelected<number>(
		store,
		musts,
		sql`count(distinct s.person_id)::int`,
	);
	return query.conditions.flatMap((c, i) => {
		const n = counts[i];
		return n && "value" in n && n.value === 0 ? [c.id] : [];
	});
}

type Evaluated =
	| Overflow
	| {
			kind: "ranked";
			preferred: Set<string>[];
			facts: Fact[];
			ranked: ReturnType<typeof rank>;
	  };

function active(roles: Roles): number {
	return Object.values(roles).reduce((n, list) => n + list.length, 0);
}

async function evaluate(
	store: DbExecutor,
	shell: Shell,
	{ claims, gates, prefer, excludes, vetoes }: Roles,
	filters: SearchFilters,
	personIds?: readonly string[],
): Promise<Evaluated> {
	const person = [
		...(personIds
			? [sql`p.person_id = any(${sql.param(personIds)}::text[])`]
			: []),
		...[...gates, ...excludes].map((c) => shell.gate(shell.at(c))),
		...shell.view(filters),
	];
	const conds = claims.map((claim) => shell.at(claim));
	const loaded = await fetchFacts(store, shell, conds, person);
	if (loaded.kind === "overflow") {
		const contributors = new Set(loaded.claims);
		return {
			kind: "overflowEvidence",
			conditions: claims.filter((_, i) => contributors.has(i)),
		};
	}
	const { facts } = loaded;
	const people = claims.some((claim) => claim.mode === "must")
		? undefined
		: await fetchPopulation(store, person);
	if (people === null) return { kind: "overflowPopulation" };
	const reached = (people ?? facts).map((f) => f.personId);
	const preferred = await fetchPreferred(
		store,
		shell,
		prefer.map((c) => shell.at(c)),
		reached,
	);
	const vetoed = await fetchVetoed(store, shell, vetoes, reached);
	return {
		kind: "ranked",
		preferred,
		facts,
		ranked: rank(
			facts,
			people ?? facts,
			claims,
			filters,
			new Date(),
			enabledModules(),
			preferred,
			vetoed,
		),
	};
}

async function present(
	store: DbExecutor,
	{
		facts,
		ranked: { ranked, facets, total },
	}: Extract<Evaluated, { kind: "ranked" }>,
	query: Query,
	roles: Roles,
	filters: SearchFilters,
	limit: number,
	empty: EmptyReason | null,
	shell: Shell,
): Promise<SearchOutcome> {
	const { claims } = roles;
	const verifiable = criteria(query).length > 0;
	const counted = { facets, total };
	const page = ranked.slice(0, limit);
	const personIds = page.map((row) => row.personId);
	const people =
		personIds.length === 0
			? []
			: await store
					.select(RESULT_COLUMNS)
					.from(personCard)
					.where(inArray(personCard.personId, personIds));
	const personById = new Map(people.map((person) => [person.personId, person]));
	if (claims.length === 0 && !verifiable)
		return {
			order: "person",
			claims: [],
			...counted,
			empty,
			results: page.flatMap((row) => {
				const person = personById.get(row.personId);
				return person ? [{ person }] : [];
			}),
		};
	if (page.length === 0)
		return {
			order: "evidence",
			verifiable,
			claims,
			results: [],
			...counted,
			empty,
		};

	const kept = pageEvidence(facts, claims, filters, new Set(personIds));
	const verification = await verificationClaims(
		store,
		shell,
		query,
		roles,
		kept,
		personIds,
	);
	const ids = [...new Set([...kept.values()].flat().map((fact) => fact.id))];
	const segments = ids.length
		? await store
				.select({
					id: experience.id,
					kind: experience.kind,
					startDate: experience.startDate,
					endDate: experience.endDate,
					company: experience.company,
					department: experience.department,
					title: experience.title,
					seqL1: experience.seqL1,
					seqL2: experience.seqL2,
					seqL3: experience.seqL3,
				})
				.from(experience)
				.where(sql`${experience.id}=any(${sql.param(ids)}::int[])`)
		: [];
	const segById = new Map(segments.map((segment) => [segment.id, segment]));
	const results: RankedResult[] = page.flatMap((row) => {
		const person = personById.get(row.personId);
		if (!person) return [];
		const evidence = (kept.get(row.personId) ?? []).flatMap<Evidence>(
			(fact) => {
				const segment = segById.get(fact.id);
				const claim = claims[fact.claim];
				if (!segment || !claim) return [];
				return [
					{
						experienceId: segment.id,
						conditionId: claim.id,
						verdict: fact.verdict,
						matchScore: fact.matchScore,
						quote: fact.quote,
						reason: fact.reason,
						kind: segment.kind,
						claim: fact.claim,
						route: fact.route,
						phrase: fact.phrase,
						engagement: fact.engagement,
						startDate: segment.startDate,
						endDate: segment.endDate,
						company: segment.company,
						department: segment.department,
						title: segment.title,
						seq: dots(segment.seqL1, segment.seqL2, segment.seqL3),
					},
				];
			},
		);
		return [
			{
				person,
				depth: row.depth,
				verification: aggregatePersonVerification(
					row.personId,
					verification.get(row.personId) ?? [],
				),
				basis: row.basis,
				evidence,
			},
		];
	});
	return { order: "evidence", verifiable, claims, results, ...counted, empty };
}

type ConditionProbe = {
	id: string;
	people: number | null;
	problem: string | null;
};

type ProbeResult = {
	conditions: ConditionProbe[];
	total: number | null;
	overflow: string[];
};

export async function probe(
	query: Query,
	rootTurnId: string,
): Promise<ProbeResult> {
	const roles = rolesOf(query);
	return prepared(query, rootTurnId, async (store, ready, problems) => {
		const counts = await eachSelected<number>(
			store,
			ready,
			sql`count(distinct s.person_id)::int`,
		);
		const results: ConditionProbe[] = query.conditions.map((c, i) => {
			const n = counts[i];
			return {
				id: c.id,
				people: n && "value" in n ? n.value : null,
				problem: problems[i]?.text ?? (n && "problem" in n ? n.problem : null),
			};
		});
		const none = {
			total: null,
			overflow: [],
		};
		const runnable =
			results.every((r) => r.problem === null) && active(roles) > 0;
		if (!runnable) return { conditions: results, ...none };
		const found = await restricted(store, () =>
			evaluate(store, new Shell(query, ready), roles, {}),
		);
		if (found.kind !== "ranked")
			return {
				conditions: results,
				...none,
				overflow:
					found.kind === "overflowEvidence"
						? found.conditions.map((c) => c.id)
						: [],
			};
		return { conditions: results, total: found.ranked.total, overflow: [] };
	});
}

export function withSearchFacts<T>(
	query: Query,
	scope: Scope,
	read: (
		store: DbExecutor,
		ranked: readonly { personId: string }[],
		facts: Fact[],
	) => Promise<T>,
) {
	return prepared(
		query,
		null,
		async (store, ready, problems) => {
			if (problems.some(Boolean)) return null;
			const found = await restricted(store, () =>
				evaluate(store, new Shell(query, ready), rolesOf(query), {}),
			);
			if (found.kind !== "ranked") return null;
			return read(store, found.ranked.ranked, found.facts);
		},
		scope,
	);
}

type ConditionSelection = {
	id: string;
	selected: string[] | null;
	problem: string | null;
};

export async function selection(query: Query): Promise<ConditionSelection[]> {
	return prepared(query, null, async (store, ready, problems) => {
		const lists = await eachSelected<string[]>(
			store,
			ready,
			sql`coalesce(array_agg(concat_ws(':', s.person_id, s.id)), '{}')`,
		);
		return query.conditions.map((c, i) => {
			const n = lists[i];
			return {
				id: c.id,
				selected: n && "value" in n ? n.value.sort() : null,
				problem: problems[i]?.text ?? (n && "problem" in n ? n.problem : null),
			};
		});
	});
}

type ConditionProblem = { text: string; disabledModule?: ModuleId };

type Run<T> = (
	store: DbExecutor,
	ready: readonly (Compiled | null)[],
	problems: readonly (ConditionProblem | null)[],
) => Promise<T>;

async function prepared<T>(
	query: Query,
	rootTurnId: string | null,
	run: Run<T>,
	scope: Scope = chainScope(rootTurnId),
): Promise<T> {
	return withCorpusSnapshot(scope, (store) => preparedIn(store, query, run));
}
async function preparedIn<T>(
	store: DbExecutor,
	query: Query,
	run: Run<T>,
	personIds?: readonly string[],
): Promise<T> {
	const { ready, problems, matched } = await prepareConditions(store, query);
	if (!matched.size) return run(store, ready, problems);
	const hits = await hitSelection(store, query.conditions, matched, personIds);
	return materializeHits(store, hits, personIds !== undefined, () =>
		run(store, ready, problems),
	);
}

async function prepareConditions(store: DbExecutor, query: Query) {
	const checked = await Promise.all(
		query.conditions.map((c) => (c.off ? null : compiledOf(c))),
	);
	const compiled = checked.map((r) => (r?.ok ? r.compiled : null));
	const problems: (ConditionProblem | null)[] = checked.map((r) =>
		r && !r.ok ? { text: r.problem, disabledModule: r.disabledModule } : null,
	);
	const seeking = compiled.flatMap((c, i) =>
		c && seeks(c.condition) ? [{ index: i, seek: c.condition.seek }] : [],
	);
	const perSeek = await matchedPhrasesIn(
		store,
		seeking.map((s) => s.seek),
	);
	const matched = new Map(
		seeking.map((s, at) => [s.index, perSeek[at] as MatchedPhrases]),
	);
	for (const [i, one] of matched)
		if ("problem" in one) problems[i] = { text: one.problem };
	const ready = compiled.map((c, i) => (problems[i] === null ? c : null));
	return { ready, problems, matched };
}

/**
 * 临时表没有统计信息。只为几个人建的命中表补一次统计几乎不花时间，
 * 却能避免规划器按默认行数选出逐行重算人员视图的计划；全名单的命中表不补，统计本身比它省下的还贵。
 */
async function materializeHits<T>(
	store: DbExecutor,
	hits: SQL,
	narrowed: boolean,
	run: () => Promise<T>,
) {
	await store.execute(sql`create temp table hit on commit drop as ${hits}`);
	try {
		if (narrowed) await store.execute(sql`analyze hit`);
		await shareTemp(store, "hit");
		return await run();
	} finally {
		await store.execute(sql`drop table if exists pg_temp.hit`);
	}
}

async function eachSelected<T>(
	store: DbExecutor,
	ready: readonly (Compiled | null)[],
	aggregate: SQL,
): Promise<({ value: T } | { problem: string } | null)[]> {
	const out: ({ value: T } | { problem: string } | null)[] = [];
	for (const [i, one] of ready.entries()) {
		if (!one) {
			out.push(null);
			continue;
		}
		try {
			const value = await restricted(store, async () => {
				const { rows } = await store.execute<{ v: T }>(
					sql`select ${aggregate} as v from (${selectedOf(one, i)}) s`,
				);
				return rows[0]?.v as T;
			});
			out.push({ value });
		} catch (error) {
			const problem = sandboxProblem(error);
			if (problem === null) throw error;
			out.push({ problem });
		}
	}
	return out;
}

function selectedOf(one: Compiled, i: number): SQL {
	const c = one.condition;
	if (c.from === "person")
		return sql`select p.person_id, null::int as id from person p where ${one.where}`;
	const segments = sql`select distinct e.person_id, e.id, e.months
		from ${segmentsOf(one, i)} ${whereAll([one.where])}`;
	return c.minMonths
		? sql`with s as (${segments})
			select s.person_id, s.id from s
			where s.person_id in (
				select person_id from s group by person_id having sum(months) >= ${c.minMonths})`
		: sql`select s.person_id, s.id from (${segments}) s`;
}

export async function matchPerson(
	store: DbExecutor,
	query: Query,
	person: string,
) {
	const roles = rolesOf(query);
	if (!active(roles)) return null;
	return preparedIn(
		store,
		query,
		async (store, ready, problems) => {
			if (problems.some(Boolean))
				throw new InvalidQueryError("关联搜索的条件无法执行");
			const shell = new Shell(query, ready);
			const found = await restricted(store, () =>
				evaluate(store, shell, roles, {}, [person]),
			);
			if (found.kind !== "ranked")
				throw new DomainError("候选人的经历超过搜索上限");
			if (!found.ranked.total) return null;
			const { facts } = found;
			const kept = pageEvidence(facts, roles.claims, {}, new Set([person]));
			const claims = await verificationClaims(
				store,
				shell,
				query,
				roles,
				kept,
				[person],
			);
			const { status } = aggregatePersonVerification(
				person,
				claims.get(person) ?? [],
			);
			if (status === "unfit") return null;
			const hits = new Set<QueryCondition>([
				...roles.gates,
				...roles.prefer.filter((_, i) => found.preferred[i]?.has(person)),
			]);
			for (const fact of facts) {
				const claim = roles.claims[fact.claim];
				if (
					claim &&
					(claim.mode !== "boost" ||
						!claim.seek.criterion ||
						fact.verdict === "fit")
				)
					hits.add(claim);
			}
			return {
				status:
					status === "fit" || status === "neutral"
						? ("matched" as const)
						: ("candidate" as const),
				labels: query.conditions.filter((c) => hits.has(c)).map((c) => c.label),
			};
		},
		[person],
	);
}
