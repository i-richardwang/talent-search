import "@tanstack/react-start/server-only";
import { inArray, type SQL, sql } from "drizzle-orm";
import type { DimSource } from "#/kernel/dimensions";
import type { Engagement } from "#/kernel/engagement";
import { dots } from "#/kernel/format";
import type { ModuleId } from "#/kernel/modules";
import {
	type Claim,
	type Exclusion,
	type Query,
	type QueryCondition,
	type Roles,
	rolesOf,
	seeks,
} from "#/kernel/search/query";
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
	type EmptyReason,
	emptyReason,
	type Incomplete,
	inactiveReason,
	type Overflow,
} from "./empty";
import type { SearchFilters } from "./params";
import {
	descriptionMatches,
	type MatchedPhrases,
	matchedPhrasesIn,
} from "./phrases";
import {
	engagementWeight,
	type Fact,
	order,
	type PopulationFact,
	pageEvidence,
	type Ranked,
	rank,
} from "./rank";
import {
	type Evidence,
	emptyFacets,
	type Facets,
	type RankedResult,
	type ResultPerson,
	type SearchOutcome,
} from "./result";
import { criterionKey, SEGMENT_CONTENT } from "./verdict";
import {
	ENGAGEMENT_FACTOR,
	FACT_MAX,
	RESULT_PAGE,
	type Route,
} from "./weights";

type Compiled = { condition: QueryCondition; where: SQL };

class InvalidQueryError extends Error {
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

/** 物化临时表 hit；cond、fits、phrase_id 仅供执行外壳使用，不向模型 where 暴露（见 catalog.ts 的 HIT）。 */
async function materializeHits(
	store: DbExecutor,
	conditions: readonly QueryCondition[],
	matched: ReadonlyMap<number, MatchedPhrases>,
	rootTurnId: string | null,
	personId?: string,
): Promise<void> {
	const edges: { cond: number; phraseId: number }[] = [];
	const whole: number[] = [];
	const description = await descriptionMatches(
		store,
		[...matched].flatMap(([cond, phrases]) => {
			const seek = conditions[cond]?.seek;
			return seek?.criterion && "phraseIds" in phrases ? seek.patterns : [];
		}),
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
	await store.execute(sql`
		create temp table hit on commit drop as
		with primary_hits as (
			select q.cond, ep.experience_id, ep.route::text as route,
				case when ep.route = 'skill' then ph.text end as phrase,
				ep.phrase_id, ep.engagement::text as engagement
			from unnest(
				${sql.param(edges.map((r) => r.cond))}::int[],
				${sql.param(edges.map((r) => r.phraseId))}::int[]
			) as q(cond, phrase_id)
			join experience_phrase ep on ep.phrase_id = q.phrase_id
			join phrase ph on ph.id = ep.phrase_id
			union all
			select w.cond, e.id,
				case e.kind when 'internal' then 'role' else 'title' end,
				null::text, null::int, null::text
			from unnest(${sql.param(whole)}::int[]) as w(cond)
			cross join experience e
		), caught as (
			select *, false as fallback from primary_hits
			${
				rawHits.length
					? sql`
				union all
				select f.cond, f.id, 'description', null::text, null::int, null::text, true
				from unnest(
					${sql.param(rawHits.map((r) => r.cond))}::int[],
					${sql.param(rawHits.map((r) => r.id))}::int[]
				) as f(cond, id)
				where not exists (
					select 1 from primary_hits p where p.cond=f.cond and p.experience_id=f.id)
			`
					: sql``
			}
		)
		select k.cond, e.id as experience_id, e.person_id, k.route,
			case when c.criterion_key is null then true else v.fits end as fits,
			v.match_score, k.phrase, k.phrase_id, k.engagement, k.fallback
		from caught k
		join unnest(
			${sql.param(criteria.map((c) => c.cond))}::int[],
			${sql.param(criteria.map((c) => c.key))}::text[]
		) as c(cond, criterion_key) on c.cond = k.cond
		join experience e on e.id = k.experience_id
		left join experience_verdict v
			on v.root_turn_id = ${rootTurnId}::text
			and v.criterion_key = c.criterion_key and v.content = ${SEGMENT_CONTENT}
		where ${personId ? sql`e.person_id = ${personId} and` : sql``} not e.unemployed and v.fits is distinct from false`);
	await shareTemp(store, "hit");
}

function segmentsOf(c: Compiled, index: number): SQL {
	return seeks(c.condition)
		? sql`experience e join hit h on h.experience_id = e.id and h.cond = ${index}`
		: sql`experience e`;
}

const COUNTED = sql`h.fits`;

const UNCONFIRMED = sql`h.fits is null`;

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

	/** exclude 仅在 SQL 侧排除已确认命中，未确认段留由 unconfirmed 单独追踪。 */
	gate(i: number): SQL {
		const c = this.compiled(i);
		const { condition } = c;
		if (condition.from === "person") return c.where;
		const own = sql`e.person_id = p.person_id`;
		if (condition.mode === "exclude")
			return sql`not exists (select 1 from ${segmentsOf(c, i)} ${whereAll([
				own,
				c.where,
				...(seeks(condition) ? [COUNTED] : []),
			])})`;
		const where = whereAll([own, c.where]);
		return condition.minMonths
			? sql`(select coalesce(sum(e.months), 0) from experience e ${where}) >= ${condition.minMonths}`
			: sql`exists (select 1 from experience e ${where})`;
	}

	unconfirmed(i: number, person: readonly SQL[]): SQL {
		const c = this.compiled(i);
		return sql`
			select ${i}::int as cond, e.id, e.person_id, bool_and(h.fallback) as fallback
			from ${segmentsOf(c, i)}
			join person p on p.person_id = e.person_id
			${whereAll([c.where, UNCONFIRMED, ...person])}
			group by e.id, e.person_id`;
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
				h.fits, h.fallback, h.match_score as "matchScore", h.phrase, h.engagement, e.id, e.person_id,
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
	fallback: boolean;
	id: number;
	route: Route;
	fits: true | null;
	matchScore: Fact["matchScore"];
	phrase: string | null;
	engagement: Engagement | null;
	person_id: string;
	end_date: string | null;
} & Pick<Fact, keyof DimSource>;

type PendingFact = Fact & { fallback: boolean };

type FactLoad =
	| { kind: "loaded"; facts: Fact[]; unconfirmed: PendingFact[] }
	| { kind: "overflow"; claims: number[] };

/** 此处不应用分面维度筛选，以便在内存中为各维独立计算分面计数。 */
async function fetchFacts(
	store: DbExecutor,
	shell: Shell,
	claims: readonly number[],
	person: readonly SQL[],
): Promise<FactLoad> {
	if (claims.length === 0)
		return { kind: "loaded", facts: [], unconfirmed: [] };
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
	const counted: Fact[] = [];
	const unconfirmed: PendingFact[] = [];
	for (const {
		person_id,
		cond,
		end_date,
		fits,
		fallback,
		...dims
	} of rows.rows) {
		const at = position.get(cond);
		if (at === undefined) throw new Error(`取数返回了不存在的主张 ${cond}`);
		const fact = { ...dims, personId: person_id, claim: at, endDate: end_date };
		if (fits) counted.push(fact);
		else unconfirmed.push({ ...fact, fallback });
	}
	return { kind: "loaded", facts: counted, unconfirmed };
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

type Candidate = {
	external: boolean;
	personId: string;
	level: string;
	levelRank: number | null;
};

type Unconfirmed = {
	cond: number;
	id: number;
	personId: string;
	fallback: boolean;
};

async function fetchUnconfirmedExclusions(
	store: DbExecutor,
	shell: Shell,
	excludes: readonly Exclusion[],
	personIds: string[],
): Promise<Unconfirmed[] | null> {
	if (excludes.length === 0 || personIds.length === 0) return [];
	const eligible = [sql`p.person_id = any(${sql.param(personIds)}::text[])`];
	const pending = sql.join(
		excludes.map((c) => sql`(${shell.unconfirmed(shell.at(c), eligible)})`),
		sql` union all `,
	);
	const { rows } = await store.execute<{
		cond: number;
		id: number;
		person_id: string;
		fallback: boolean;
	}>(sql`select * from (${pending}) pending limit ${FACT_MAX + 1}`);
	if (rows.length > FACT_MAX) return null;
	return rows.map((row) => ({
		cond: row.cond,
		id: row.id,
		personId: row.person_id,
		fallback: row.fallback,
	}));
}

/** 加分条件的未确认段不影响名单完整性，仅必须与排除条件决定入围资格。 */
function deciding(
	query: Query,
	unconfirmed: readonly Unconfirmed[],
): Unconfirmed[] {
	return unconfirmed.filter((u) => query.conditions[u.cond]?.mode !== "boost");
}

function heightOf(candidate: Candidate | undefined): number {
	return candidate?.levelRank ?? Number.NEGATIVE_INFINITY;
}

function higherFirst(a: Candidate | undefined, b: Candidate | undefined) {
	const [x, y] = [heightOf(a), heightOf(b)];
	return x === y ? 0 : y - x;
}

function incompleteOf(
	candidates: readonly Candidate[],
	unconfirmed: readonly Unconfirmed[],
): Incomplete | undefined {
	if (unconfirmed.length === 0) return undefined;
	if (candidates.some((c) => c.external)) return { above: null, mixed: true };
	const byId = new Map(candidates.map((c) => [c.personId, c]));
	let top = Number.NEGATIVE_INFINITY;
	for (const u of unconfirmed)
		top = Math.max(top, heightOf(byId.get(u.personId)));
	let above: Candidate | null = null;
	for (const c of candidates)
		if (heightOf(c) > top && (!above || heightOf(c) < heightOf(above)))
			above = c;
	return { above: above?.level || null };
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
					claims,
					...noOne(),
					empty: inactiveReason(query),
				};
			const found = await restricted(store, () =>
				evaluate(store, new Shell(query, ready), roles, filters),
			);
			if (found.kind === "overflowEvidence")
				return { order: "evidence", claims, ...noOne(), empty: found };
			if (found.kind === "overflowPopulation")
				return {
					...(claims.length > 0
						? { order: "evidence" as const, claims }
						: { order: "person" as const, claims: [] as [] }),
					...noOne(),
					empty: found,
				};
			const incomplete = incompleteOf(
				found.candidates,
				deciding(query, found.unconfirmed),
			);
			const empty = await emptyReason({
				filters,
				total: found.ranked.total,
				incomplete,
				nobody: () => nobodyOf(store, ready, query),
			});
			return present(store, found, claims, filters, limit, {
				incomplete,
				empty,
			});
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
			candidateFacts: Fact[];
			ranked: ReturnType<typeof rank>;
			candidates: Candidate[];
			unconfirmed: Unconfirmed[];
	  };

function active({ claims, gates, prefer, excludes }: Roles): number {
	return claims.length + gates.length + prefer.length + excludes.length;
}

async function evaluate(
	store: DbExecutor,
	shell: Shell,
	{ claims, gates, prefer, excludes }: Roles,
	filters: SearchFilters,
	personId?: string,
): Promise<Evaluated> {
	const person = [
		...(personId ? [sql`p.person_id = ${personId}`] : []),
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
	const all = [...loaded.facts, ...loaded.unconfirmed];
	const people = claims.some((claim) => claim.mode === "must")
		? undefined
		: await fetchPopulation(store, person);
	if (people === null) return { kind: "overflowPopulation" };
	const preferred = await fetchPreferred(
		store,
		shell,
		prefer.map((c) => shell.at(c)),
		(people ?? all).map((f) => f.personId),
	);
	const now = new Date();
	const judgedExcludes = excludes.filter((c) => c.seek?.criterion);
	// 计算待确认排除项时不带分面筛选，确保切换分面时涉及的候选人也被纳入确认范围
	const eligible =
		judgedExcludes.length > 0
			? order(
					all,
					people ?? all,
					claims,
					{},
					now,
					preferred,
					engagementWeight,
				).map((row) => row.personId)
			: [];
	const onExclusions = await fetchUnconfirmedExclusions(
		store,
		shell,
		judgedExcludes,
		eligible,
	);
	if (onExclusions === null)
		return { kind: "overflowEvidence", conditions: judgedExcludes };
	const undecided = new Set(onExclusions.map((u) => u.personId));
	const decided = <T extends { personId: string }>(rows: T[]) =>
		rows.filter((row) => !undecided.has(row.personId));
	const facts = decided(loaded.facts);
	const ranked = rank(
		facts,
		people ? decided(people) : facts,
		claims,
		filters,
		now,
		enabledModules(),
		preferred,
	);
	const hoped =
		loaded.unconfirmed.length > 0 || undecided.size > 0
			? order(
					all,
					people ?? all,
					claims,
					filters,
					now,
					preferred,
					engagementWeight,
				)
			: ranked.ranked;
	const among = new Set(hoped.map((row) => row.personId));
	const levels = new Map<string, PopulationFact>();
	for (const row of people ?? all)
		if (!levels.has(row.personId)) levels.set(row.personId, row);
	return {
		kind: "ranked",
		preferred,
		candidateFacts: all,
		facts,
		ranked,
		candidates: hoped.map(({ personId }) => ({
			personId,
			external: levels.get(personId)?.talentType === "外部候选人",
			level: levels.get(personId)?.level ?? "",
			levelRank: levels.get(personId)?.levelRank ?? null,
		})),
		unconfirmed: [
			...loaded.unconfirmed.map((fact) => ({
				cond: conds[fact.claim] as number,
				id: fact.id,
				personId: fact.personId,
				fallback: fact.fallback,
			})),
			...onExclusions,
		].filter((u) => among.has(u.personId)),
	};
}

async function present(
	store: DbExecutor,
	{
		facts,
		ranked: { ranked, facets, total },
	}: Extract<Evaluated, { kind: "ranked" }>,
	claims: Claim[],
	filters: SearchFilters,
	limit: number,
	{
		incomplete,
		empty,
	}: {
		incomplete: Incomplete | undefined;
		empty: EmptyReason | null;
	},
): Promise<SearchOutcome> {
	const counted = { facets, total, ...(incomplete && { incomplete }) };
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
	if (claims.length === 0)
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
		return { order: "evidence", claims, results: [], ...counted, empty };

	const kept = pageEvidence(facts, claims, filters, new Set(personIds));
	const ids = [...new Set([...kept.values()].flat().map((fact) => fact.id))];
	const segments = await store
		.select()
		.from(experience)
		.where(inArray(experience.id, ids));
	const segById = new Map(segments.map((segment) => [segment.id, segment]));
	const results: RankedResult[] = page.flatMap((row) => {
		const person = personById.get(row.personId);
		if (!person) return [];
		const evidence = (kept.get(row.personId) ?? []).flatMap<Evidence>(
			(fact) => {
				const segment = segById.get(fact.id);
				if (!segment) return [];
				return [
					{
						experienceId: segment.id,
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
				basis: row.basis,
				evidence,
			},
		];
	});
	return { order: "evidence", claims, results, ...counted, empty };
}

type ConditionProbe = {
	id: string;
	people: number | null;
	problem: string | null;
};

type ProbeResult = {
	conditions: ConditionProbe[];
	total: number | null;
	candidates: number | null;
	unconfirmed: {
		condition: QueryCondition;
		experienceId: number;
		fallback: boolean;
	}[];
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
			candidates: null,
			unconfirmed: [],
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
		const byId = new Map(found.candidates.map((c) => [c.personId, c]));
		const order = new Map(found.candidates.map((c, at) => [c.personId, at]));
		const required = deciding(query, found.unconfirmed);
		const pending = required.length ? required : found.unconfirmed;
		const channels = Map.groupBy(pending, (u) => u.fallback);
		const primary = channels.get(false) ?? [];
		const fallbackHits = channels.get(true) ?? [];
		const isExternal = (u: Unconfirmed) =>
			byId.get(u.personId)?.external ?? false;
		let outsideFirst = false;
		if (
			[primary, fallbackHits].some(
				(rows) => rows.some(isExternal) && rows.some((u) => !isExternal(u)),
			)
		) {
			// 按已判定数量选择先发队列，避免剩余一个名额时持续偏向同一侧。
			const keys = new Set(
				pending.flatMap(({ cond }) => {
					const criterion = query.conditions[cond]?.seek?.criterion;
					return criterion ? [criterionKey(criterion)] : [];
				}),
			);
			const balance = await store.execute<{ outside_first: boolean }>(sql`select
				count(*) filter(where p.talent_type='在职员工')>count(*) filter(where p.talent_type='外部候选人') as outside_first
				from experience_verdict v join experience e on v.content=${SEGMENT_CONTENT} join person_card p using(person_id)
				where v.root_turn_id=${rootTurnId} and v.criterion_key=any(${sql.param([...keys])}::text[])`);
			outsideFirst = balance.rows[0]?.outside_first ?? false;
		}
		const ordered = (rows: Unconfirmed[]) => {
			rows.sort(
				(a, b) =>
					higherFirst(byId.get(a.personId), byId.get(b.personId)) ||
					(order.get(a.personId) ?? 0) - (order.get(b.personId) ?? 0) ||
					a.cond - b.cond ||
					a.id - b.id,
			);
			const queues = Map.groupBy(rows, isExternal);
			const first = queues.get(outsideFirst) ?? [];
			const second = queues.get(!outsideFirst) ?? [];
			const interleaved: Unconfirmed[] = [];
			for (let i = 0; i < Math.max(first.length, second.length); i++) {
				const a = first[i];
				const b = second[i];
				if (a) interleaved.push(a);
				if (b) interleaved.push(b);
			}
			return interleaved;
		};
		const seen = new Map<string, Set<number>>();
		const unconfirmed: ProbeResult["unconfirmed"] = [];
		for (const { cond, id, fallback } of [
			...ordered(primary),
			...ordered(fallbackHits),
		]) {
			const condition = query.conditions[cond];
			const criterion = condition?.seek?.criterion;
			if (!criterion) continue;
			const ids = seen.get(criterion) ?? new Set<number>();
			if (ids.has(id)) continue;
			ids.add(id);
			seen.set(criterion, ids);
			unconfirmed.push({ condition, experienceId: id, fallback });
		}
		return {
			conditions: results,
			total: found.ranked.total,
			candidates: found.candidates.length,
			unconfirmed,
			overflow: [],
		};
	});
}

/** 模型调用须在回调结束释放事务后执行。 */
export async function withSearchFacts<T>(
	query: Query,
	rootTurnId: string | null,
	read: (
		store: DbExecutor,
		snapshot: {
			ranked: Ranked[];
			facts: Fact[];
			candidates: Candidate[];
			candidateFacts: Fact[];
		},
	) => Promise<T>,
): Promise<T | null> {
	const roles = rolesOf(query);
	return prepared(query, rootTurnId, async (store, ready, problems) => {
		if (problems.some((p) => p !== null) || !active(roles)) return null;
		const found = await restricted(store, () =>
			evaluate(store, new Shell(query, ready), roles, {}),
		);
		if (found.kind !== "ranked") return null;
		const { ranked, facts, candidates, candidateFacts } = found;
		return read(store, {
			ranked: ranked.ranked,
			facts,
			candidates,
			candidateFacts,
		});
	});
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
	return withCorpusSnapshot(scope, (store) =>
		preparedIn(store, query, rootTurnId, run),
	);
}
async function preparedIn<T>(
	store: DbExecutor,
	query: Query,
	rootTurnId: string | null,
	run: Run<T>,
	personId?: string,
): Promise<T> {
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
	const clearHits = () => store.execute(sql`drop table if exists pg_temp.hit`);
	await clearHits();
	try {
		await materializeHits(
			store,
			query.conditions,
			matched,
			rootTurnId,
			personId,
		);
		return await run(store, ready, problems);
	} finally {
		await clearHits();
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
	root: string,
	person: string,
) {
	const roles = rolesOf(query);
	if (!active(roles)) return null;
	return preparedIn(
		store,
		query,
		root,
		async (store, ready, problems) => {
			if (problems.some(Boolean))
				throw new InvalidQueryError("关联搜索的条件无法执行");
			const found = await restricted(store, () =>
				evaluate(store, new Shell(query, ready), roles, {}, person),
			);
			if (found.kind !== "ranked") throw new Error("候选人的经历超过搜索上限");
			if (!found.candidates.length) return null;
			const confirmed = found.ranked.total > 0;
			const facts = confirmed ? found.facts : found.candidateFacts;
			const hits = new Set<QueryCondition>([
				...roles.gates,
				...roles.prefer.filter((_, i) => found.preferred[i]?.has(person)),
			]);
			for (const fact of facts) {
				const claim = roles.claims[fact.claim];
				if (claim) hits.add(claim);
			}
			const labels = query.conditions
				.filter((c) => hits.has(c))
				.map((c) => c.label);
			return {
				status: confirmed ? ("matched" as const) : ("candidate" as const),
				labels,
			};
		},
		person,
	);
}
