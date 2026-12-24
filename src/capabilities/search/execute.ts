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
import type { RosterView, SearchFilters } from "#/kernel/search/params";
import {
	effectivePredicate,
	type QueryCondition,
	type Roles,
	rolesOf,
	type SearchSpec,
	type Seek,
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
	claimStanding,
	NOTHING_TO_READ,
	type SegmentVerdict,
	type Verdict,
} from "#/kernel/search/verification";
import {
	ENGAGEMENT_WEIGHT,
	FACT_MAX,
	RESULT_PAGE,
	ROUTE_WEIGHT,
	UNSTATED_ENGAGEMENT,
} from "#/kernel/search/weights";
import { escapeLike } from "#/kernel/sql";
import { catalogExperience } from "#/platform/db/catalog-schema";
import { compilePredicate, scopeOf } from "#/platform/db/predicate-sql";
import { restricted, sandboxProblem } from "#/platform/db/sandbox";
import { experience, personCard } from "#/platform/db/schema";
import {
	chainScope,
	type DbExecutor,
	type Scope,
	withCorpusSnapshot,
} from "#/platform/db/snapshot";
import { enabledModules } from "#/platform/runtime/deployment";
import { matchedPhrasesIn } from "./phrases";
import {
	type Fact,
	facetsOf,
	type Pool,
	type PopulationFact,
	pageEvidence,
	queueOrder,
	type Ranked,
	rosterOf,
	type Vetoes,
} from "./rank";
import {
	rubricVersion,
	SEGMENT_CONTENT,
	underCriterion,
	verdictKeySql,
} from "./verdict";

type Verdicts = ReadonlyMap<number, SegmentVerdict>;

/** 一条可以执行的条件。segments 是逐段看的来源：全部经历，或经历与命中 h 的连接。 */
type Compiled = {
	condition: QueryCondition;
	where: SQL;
	segments: SQL;
	verdicts: Verdicts;
};

export class InvalidQueryError extends DomainError {
	override name = "InvalidQueryError";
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

/** 命中的段按列存成数组：在应用角色下取出，原样绑进只读角色的查询，执行期间不建任何表。 */
type HitRow = {
	cond: number;
	ids: string;
	routes: string;
	phrases: string;
	phrase_ids: string;
	engagements: string;
};

type Seeking = { cond: number; seek: Seek; phraseIds: number[] };

const SEGMENTS = sql`experience e`;

/** 不靠字面召回的条件逐段都算命中，来源按经历种类说。 */
const EVERY_SEGMENT = sql`experience e cross join lateral (
	select case e.kind when 'internal' then 'role' else 'title' end as route,
		null::text as phrase, null::int as phrase_id, null::text as engagement) h`;

const listedSegments = (hit: HitRow) => sql`experience e join unnest(
	${hit.ids}::int[], ${hit.routes}::text[], ${hit.phrases}::text[],
	${hit.phrase_ids}::int[], ${hit.engagements}::text[]
) as h(experience_id, route, phrase, phrase_id, engagement) on h.experience_id = e.id`;

const NO_HITS = {
	ids: "{}",
	routes: "{}",
	phrases: "{}",
	phrase_ids: "{}",
	engagements: "{}",
};

const ofPeople = (personIds?: readonly string[]) =>
	personIds
		? sql`e.person_id = any(${sql.param(personIds)}::text[])`
		: sql`true`;

async function fetchHits(
	store: DbExecutor,
	seeking: readonly Seeking[],
	personIds?: readonly string[],
): Promise<Map<number, HitRow>> {
	const listed = seeking.filter(({ seek }) => seek.patterns.length > 0);
	if (listed.length === 0) return new Map();
	const edges = listed.flatMap(({ cond, phraseIds }) =>
		phraseIds.map((phraseId) => ({ cond, phraseId })),
	);
	const { rows } = await store.execute<HitRow>(sql`
		select q.cond, array_agg(ep.experience_id)::text as ids,
			array_agg(ep.route)::text as routes,
			array_agg(case when ep.route = 'skill' then ph.text end)::text as phrases,
			array_agg(ep.phrase_id)::text as phrase_ids,
			array_agg(ep.engagement)::text as engagements
		from unnest(
			${sql.param(edges.map((r) => r.cond))}::int[],
			${sql.param(edges.map((r) => r.phraseId))}::int[]
		) as q(cond, phrase_id)
		join experience_phrase ep on ep.phrase_id = q.phrase_id
		join phrase ph on ph.id = ep.phrase_id
		join ${catalogExperience()} e on e.id = ep.experience_id
		where ${ofPeople(personIds)}
		group by q.cond`);
	return new Map(rows.map((row) => [row.cond, row]));
}

/**
 * 带判据的条件在这些段上已有的核验结论；没有判据就没有结论可读。
 * 有命中的段就按键逐段取；没有字面可召回的条件人人的经历都算候选，先看这条判据名下有没有结论，没有就不必翻经历。
 */
async function fetchVerdicts(
	store: DbExecutor,
	seeking: readonly Seeking[],
	hits: ReadonlyMap<number, HitRow>,
	personIds?: readonly string[],
): Promise<Map<number, Map<number, SegmentVerdict>>> {
	const out = new Map<number, Map<number, SegmentVerdict>>();
	const add = (cond: number, id: number, output: SegmentVerdict) => {
		const known = out.get(cond) ?? new Map<number, SegmentVerdict>();
		out.set(cond, known.set(id, output));
	};
	const listed: SQL[] = [];
	const open: SQL[] = [];
	for (const { cond, seek } of seeking) {
		if (!seek.criterion) continue;
		const ids = hits.get(cond)?.ids;
		if (seek.patterns.length === 0)
			open.push(sql`
				select ${cond}::int as cond, split_part(v.input_key, ':', 2) as content, v.output
				from conclusion v where v.kind = 'assess' and v.fn_version = ${rubricVersion()}
					and ${underCriterion(seek.criterion)} and v.output is not null`);
		else if (ids)
			listed.push(sql`
				select ${cond}::int as cond, e.id, ${verdictKeySql(seek.criterion)} as key
				from experience e where e.id = any(${ids}::int[])`);
	}
	if (listed.length > 0) {
		const { rows } = await store.execute<{
			cond: number;
			id: number;
			output: SegmentVerdict;
		}>(sql`
			with wanted as materialized (${sql.join(listed, sql` union all `)})
			select w.cond, w.id, v.output from wanted w
			join conclusion v on v.kind = 'assess' and v.fn_version = ${rubricVersion()}
				and v.input_key = w.key
			where v.output is not null`);
		for (const { cond, id, output } of rows) add(cond, id, output);
	}
	if (open.length > 0) {
		const { rows: known } = await store.execute<{
			cond: number;
			content: string;
			output: SegmentVerdict;
		}>(sql.join(open, sql` union all `));
		if (known.length === 0) return out;
		const contents = [...new Set(known.map((row) => row.content))];
		const { rows } = await store.execute<{ id: number; content: string }>(sql`
			select e.id, ${SEGMENT_CONTENT} as content from experience e
			where e.id in (select id from ${catalogExperience()}) and ${ofPeople(personIds)}
				and ${SEGMENT_CONTENT} = any(${sql.param(contents)}::text[])`);
		const segments = Map.groupBy(rows, (row) => row.content);
		for (const { cond, content, output } of known)
			for (const { id } of segments.get(content) ?? []) add(cond, id, output);
	}
	return out;
}

function gateOf({ condition, where, segments }: Compiled): SQL {
	if (condition.from === "person") return where;
	const own = whereAll([sql`e.person_id = p.person_id`, where]);
	if (condition.mode === "exclude")
		return sql`not exists (select 1 from ${segments} ${own})`;
	return condition.minMonths
		? sql`(select coalesce(sum(e.months), 0) from ${SEGMENTS} ${own}) >= ${condition.minMonths}`
		: sql`exists (select 1 from ${SEGMENTS} ${own})`;
}

function viewOf(
	filters: Pick<SearchFilters, "company" | "department" | "school">,
): SQL[] {
	const segment = (field: "company" | "department", names: readonly string[]) =>
		sql`exists (select 1 from ${SEGMENTS} ${whereAll([
			sql`e.person_id = p.person_id`,
			placeLike(field, names),
		])})`;
	return [
		...(filters.company?.length ? [segment("company", filters.company)] : []),
		...(filters.department?.length
			? [segment("department", filters.department)]
			: []),
		...(filters.school?.length
			? [anyLike(filters.school, [sql`p.school`])]
			: []),
	];
}

const weighed = (column: SQL, weights: Readonly<Record<string, number>>) =>
	sql`case ${column} ${sql.join(
		Object.entries(weights).map(
			([value, weight]) => sql`when ${value} then ${weight}::double precision`,
		),
		sql` `,
	)} end`;

const HIT_WEIGHT = sql`case when h.route = 'skill'
	then ${weighed(sql`coalesce(h.engagement, ${UNSTATED_ENGAGEMENT})`, ENGAGEMENT_WEIGHT)}
	else ${weighed(sql`h.route`, ROUTE_WEIGHT)} end`;

/** 条件先逐处命中判断，再按强度每段留一处，并在 FACT_MAX 计数前完成去重。 */
function factsOf(
	{ where, segments }: Compiled,
	claim: number,
	person: readonly SQL[],
): SQL {
	return sql`
		select distinct on (e.id) ${claim}::int as claim, h.route, h.phrase,
			h.engagement, e.id, e.person_id,
			to_char(e.end_date, 'YYYY-MM-DD') as end_date, ${factSelect}
		from ${segments}
		join person p on p.person_id = e.person_id
		${whereAll([where, ...person])}
		order by e.id, ${HIT_WEIGHT} desc, h.route, h.phrase_id`;
}

const NO_VERDICT = {
	verdict: null,
	matchScore: null,
	quote: null,
	reason: null,
};

function verdictOf(
	{ verdicts }: Compiled,
	id: number,
): Pick<Fact, "verdict" | "matchScore" | "quote" | "reason"> {
	const known = verdicts.get(id);
	if (!known) return NO_VERDICT;
	const { verdict, score, quote, reason } = known;
	return { verdict, matchScore: score, quote, reason };
}

type FactRow = {
	claim: number;
	id: number;
	route: Route;
	phrase: string | null;
	engagement: Engagement | null;
	person_id: string;
	end_date: string | null;
} & Pick<Fact, keyof DimSource>;

type FactLoad =
	| { kind: "loaded"; facts: Fact[] }
	| { kind: "overflow"; claims: number[] };

/**
 * 必须项之外还有别的主张时，先定下必须项全都碰得上的人：缺一条必须项的人怎么筛都进不了名单，不必取他的段。
 * 用不着先定时为 null。
 */
async function reachedPeople(
	store: DbExecutor,
	claims: readonly Compiled[],
	person: readonly SQL[],
): Promise<string[] | null> {
	const musts = claims.filter(({ condition }) => condition.mode === "must");
	if (musts.length === 0 || claims.length === 1) return null;
	const { rows } = await store.execute<{ ids: string[] }>(sql`
		select coalesce(array_agg(p.person_id), '{}') as ids from person p
		${whereAll([
			...person,
			...musts.map(
				(must) =>
					sql`p.person_id in (select m.person_id from (${selectedOf(must)}) m)`,
			),
		])}`);
	return rows[0]?.ids ?? [];
}

/** 此处不应用分面维度筛选，以便在内存中为各维独立计算分面计数。 */
async function fetchFacts(
	store: DbExecutor,
	claims: readonly Compiled[],
	person: readonly SQL[],
): Promise<FactLoad> {
	if (claims.length === 0) return { kind: "loaded", facts: [] };
	const reached = await reachedPeople(store, claims, person);
	if (reached?.length === 0) return { kind: "loaded", facts: [] };
	const ids = sql`any(${sql.param(reached)}::text[])`;
	const within = reached
		? [sql`p.person_id = ${ids}`, sql`e.person_id = ${ids}`]
		: person;
	const facts = sql.join(
		claims.map((claim, at) => sql`(${factsOf(claim, at, within)})`),
		sql` union all `,
	);
	const { rows } = await store.execute<FactRow>(sql`
		select * from (${facts}) facts limit ${FACT_MAX + 1}`);
	if (rows.length > FACT_MAX) {
		const counts = await store.execute<{ claim: number; facts: number }>(sql`
			select claim, count(*)::int as facts from (${facts}) facts
			group by claim`);
		return {
			kind: "overflow",
			claims: overflowContributors(counts.rows, FACT_MAX),
		};
	}
	return {
		kind: "loaded",
		facts: rows.map(({ person_id, end_date, ...fact }) => ({
			...fact,
			...verdictOf(claims[fact.claim] as Compiled, fact.id),
			personId: person_id,
			endDate: end_date,
		})),
	};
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
	prefer: readonly Compiled[],
	personIds: Iterable<string>,
): Promise<Set<string>[]> {
	const sets = prefer.map(() => new Set<string>());
	const ids = [...new Set(personIds)];
	if (prefer.length === 0 || ids.length === 0) return sets;
	const met = prefer.map((c) => sql`coalesce(${gateOf(c)}, false)`);
	const rows = await store.execute<{ person_id: string; met: boolean[] }>(sql`
		select p.person_id, array[${sql.join(met, sql`, `)}] as met from person p
		where p.person_id = any(${sql.param(ids)}::text[])`);
	for (const row of rows.rows)
		row.met.forEach((yes, i) => {
			if (yes) sets[i]?.add(row.person_id);
		});
	return sets;
}

/**
 * 每个候选人在每条带判据的排除项上的结论。排除说的是人，不随维度筛选收窄：
 * 命中的每一段都要算进来，还没读的段记作没看全。
 */
async function fetchVetoes(
	store: DbExecutor,
	vetoes: readonly Compiled[],
	personIds: Iterable<string>,
): Promise<Vetoes> {
	const ids = [...new Set(personIds)];
	if (vetoes.length === 0 || ids.length === 0) return new Map();
	const parts = vetoes.map(({ where, segments, verdicts }, at) => {
		const known = [...verdicts];
		return sql`
			select ${at}::int as at, e.person_id, array_agg(distinct v.verdict) as verdicts
			from ${segments}
			join person p on p.person_id = e.person_id
			left join unnest(
				${sql.param(known.map(([id]) => id))}::int[],
				${sql.param(known.map(([, v]) => v.verdict))}::text[]
			) as v(id, verdict) on v.id = e.id
			${whereAll([where, sql`p.person_id = any(${sql.param(ids)}::text[])`])}
			group by e.person_id`;
	});
	const { rows } = await store.execute<{
		at: number;
		person_id: string;
		verdicts: (Verdict | null)[];
	}>(sql.join(parts, sql` union all `));
	const hit = new Map(rows.map((r) => [`${r.at}:${r.person_id}`, r.verdicts]));
	return new Map(
		ids.map((id) => [
			id,
			vetoes.map((_, at) =>
				claimStanding(
					"exclude",
					(hit.get(`${at}:${id}`) ?? []).map((verdict) => ({
						verdict,
						score: null,
					})),
				),
			),
		]),
	);
}

type Recalled = Pick<
	Fact,
	"personId" | "id" | "verdict" | "quote" | "reason" | "matchScore"
> & { conditionId: string; months?: number };

function criteria(spec: SearchSpec) {
	return spec.conditions.filter((c) => !c.off && c.seek?.criterion);
}

async function recall(
	store: DbExecutor,
	conditions: readonly Compiled[],
	ids: readonly string[],
): Promise<Recalled[]> {
	if (!ids.length || !conditions.length) return [];
	const parts = conditions.map(
		({ where, segments }, at) => sql`
			select distinct ${at}::int as at, e.person_id as "personId", e.id
			from ${segments}
			join person p on p.person_id = e.person_id
			${whereAll([where, sql`p.person_id = any(${sql.param(ids)}::text[])`])}`,
	);
	const { rows } = await restricted(store, () =>
		store.execute<{ at: number; personId: string; id: number }>(
			sql`${sql.join(parts, sql` union all `)} order by id`,
		),
	);
	return rows.map(({ at, personId, id }) => {
		const one = conditions[at] as Compiled;
		return {
			conditionId: one.condition.id,
			personId,
			id,
			...verdictOf(one, id),
		};
	});
}

function claimInputs(conditions: QueryCondition[], rows: Recalled[]) {
	const groups = Map.groupBy(rows, (r) => r.conditionId);
	return conditions.map(({ id, mode, minMonths, seek }) => ({
		conditionId: id,
		mode,
		minMonths,
		criterion: seek?.criterion ?? "",
		segments: (groups.get(id) ?? [])
			.toSorted((a, b) => a.id - b.id)
			.map(({ id, months, verdict, matchScore, quote, reason }) => ({
				experienceId: id,
				months,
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
	ready: Ready,
	spec: SearchSpec,
	{ claims, vetoes }: Roles,
	kept: ReadonlyMap<string, Fact[]>,
	personIds: readonly string[],
) {
	const conditions = criteria(spec);
	const rows = await recall(store, vetoes.map(ready.of), personIds);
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

/** 这次核验要看哪些人：指定编号，或按核验先后从全部候选人里挑。 */
export type VerificationPick =
	| { personIds: readonly string[] }
	| { choose: (queue: readonly Ranked[]) => readonly Ranked[] };

/** 只返回在同一快照与筛选下确属这次搜索候选人的人；其余编号不出现在结果里。 */
export async function verificationInputs(
	store: DbExecutor,
	spec: SearchSpec,
	filters: SearchFilters,
	pick: VerificationPick,
) {
	const roles = rolesOf(spec);
	const only = "personIds" in pick ? pick.personIds : undefined;
	const ready = await readyIn(store, spec, only);
	if (ready.problems.some(Boolean))
		throw new InvalidQueryError("搜索条件不可用");
	const found = await restricted(store, () =>
		evaluate(store, ready, roles, filters, only),
	);
	if (found.kind !== "ranked")
		throw new DomainError("候选人的经历超过搜索上限");
	const chosen = "choose" in pick ? pick.choose(found.queue) : found.queue;
	const listed = chosen.map((row) => row.personId);
	const kept = pageEvidence(
		found.facts,
		roles.claims,
		filters,
		new Set(listed),
	);
	const claims = await verificationClaims(
		store,
		ready,
		spec,
		roles,
		kept,
		listed,
	);
	return [...claims].map(([personId, claims]) => ({ personId, claims }));
}

/** pool 是按核验先后排好的全部候选人，只供演示数据与验收脚本核对，不经接口开放。 */
type ExecuteView = RosterView | "pool";

/** scope 缺省按搜索链发起人读取；不落搜索链的即时检索须显式传账号范围。 */
export async function execute(
	spec: SearchSpec,
	rootTurnId: string | null,
	filters: SearchFilters = {},
	limit: number = RESULT_PAGE,
	view: ExecuteView = "roster",
	scope: Scope = chainScope(rootTurnId),
): Promise<SearchOutcome> {
	const roles = rolesOf(spec);
	const { claims } = roles;
	const verifiable = criteria(spec).length > 0;
	const nothing = (empty: EmptyReason): SearchOutcome => ({
		order: "evidence",
		verifiable,
		claims,
		...noOne(),
		...NOTHING_TO_READ,
		empty,
	});
	return withCorpusSnapshot(scope, async (store) => {
		const ready = await readyIn(store, spec);
		for (const [i, problem] of ready.problems.entries())
			if (problem && !problem.disabledModule)
				throw new InvalidQueryError(
					`条件「${spec.conditions[i]?.label}」不能执行：${problem.text}`,
				);
		const ids = spec.conditions
			.filter((_, i) => Boolean(ready.problems[i]?.disabledModule))
			.map((c) => c.id);
		if (ids.length > 0) return nothing({ kind: "disabledConditions", ids });
		if (active(roles) === 0) return nothing(inactiveReason(spec));
		const found = await restricted(store, () =>
			evaluate(store, ready, roles, filters),
		);
		if (found.kind === "overflowEvidence") return nothing(found);
		if (found.kind === "overflowPopulation")
			return claims.length > 0
				? nothing(found)
				: { order: "person", claims: [], ...noOne(), empty: found };
		return present(store, ready, found, spec, roles, { filters, limit, view });
	});
}

async function nobodyOf(
	store: DbExecutor,
	ready: Ready,
	spec: SearchSpec,
): Promise<string[]> {
	const counts = await eachSelected<number>(
		store,
		ready.all.map((one) => (one?.condition.mode === "must" ? one : null)),
		sql`count(distinct s.person_id)::int`,
	);
	return spec.conditions.flatMap((c, i) => {
		const n = counts[i];
		return n && "value" in n && n.value === 0 ? [c.id] : [];
	});
}

type Candidates = Pool & { queue: Ranked[] };
type Evaluated = Overflow | ({ kind: "ranked" } & Candidates);

function active(roles: Roles): number {
	return Object.values(roles).reduce((n, list) => n + list.length, 0);
}

/** 圈出候选人并逐个定下去留。名单、分面、详情、待核验的人都只从这一份结果推出，不另算一遍。 */
async function evaluate(
	store: DbExecutor,
	ready: Ready,
	{ claims, gates, prefer, excludes, vetoes }: Roles,
	filters: SearchFilters,
	personIds?: readonly string[],
): Promise<Evaluated> {
	const person = [
		...(personIds
			? [sql`p.person_id = any(${sql.param(personIds)}::text[])`]
			: []),
		...[...gates, ...excludes].map((c) => gateOf(ready.of(c))),
		...viewOf(filters),
	];
	const loaded = await fetchFacts(store, claims.map(ready.of), person);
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
	const population = people ?? facts;
	const reached = population.map((f) => f.personId);
	const pool: Pool = {
		facts,
		population,
		preferred: await fetchPreferred(store, prefer.map(ready.of), reached),
		vetoes: await fetchVetoes(store, vetoes.map(ready.of), reached),
	};
	return {
		kind: "ranked",
		...pool,
		queue: queueOrder(pool, claims, filters, new Date()),
	};
}

type Match = Pick<RankedResult, "verification" | "evidence">;

/** 这些人的核验结论与命中的经历：名单每一行与打开着的详情共用。 */
async function matchesOf(
	store: DbExecutor,
	ready: Ready,
	facts: readonly Fact[],
	spec: SearchSpec,
	roles: Roles,
	filters: SearchFilters,
	personIds: readonly string[],
): Promise<(personId: string) => Match> {
	const { claims } = roles;
	const kept = pageEvidence(facts, claims, filters, new Set(personIds));
	const inputs = await verificationClaims(
		store,
		ready,
		spec,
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
					departmentPath: experience.departmentPath,
					title: experience.title,
					seqL1: experience.seqL1,
					seqL2: experience.seqL2,
					seqL3: experience.seqL3,
				})
				.from(experience)
				.where(sql`${experience.id}=any(${sql.param(ids)}::int[])`)
		: [];
	const segById = new Map(segments.map((segment) => [segment.id, segment]));
	return (personId) => ({
		verification: aggregatePersonVerification(
			personId,
			inputs.get(personId) ?? [],
		),
		evidence: (kept.get(personId) ?? []).flatMap<Evidence>((fact) => {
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
					departmentPath: segment.departmentPath,
					title: segment.title,
					seq: dots(segment.seqL1, segment.seqL2, segment.seqL3),
				},
			];
		}),
	});
}

async function present(
	store: DbExecutor,
	ready: Ready,
	found: Candidates,
	spec: SearchSpec,
	roles: Roles,
	{
		filters,
		limit,
		view,
	}: { filters: SearchFilters; limit: number; view: ExecuteView },
): Promise<SearchOutcome> {
	const { claims } = roles;
	const { queue } = found;
	const { roster, excluded, reading } = rosterOf(queue);
	const verifiable = criteria(spec).length > 0;
	// 人数与分面始终说的是已确认的名单，换看不符的人时也不变。
	const counted = {
		facets: facetsOf(found, claims, filters, enabledModules()),
		total: roster.length,
		empty: await emptyReason({
			filters,
			pool: queue.length,
			total: roster.length,
			reading,
			nobody: () => nobodyOf(store, ready, spec),
		}),
	};
	const page = { roster, excluded, pool: queue }[view].slice(0, limit);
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
			results: page.flatMap((row) => {
				const person = personById.get(row.personId);
				return person ? [{ person }] : [];
			}),
		};
	const matchOf = await matchesOf(
		store,
		ready,
		found.facts,
		spec,
		roles,
		filters,
		personIds,
	);
	return {
		order: "evidence",
		verifiable,
		claims,
		...counted,
		...reading,
		results: page.flatMap((row): RankedResult[] => {
			const person = personById.get(row.personId);
			if (!person) return [];
			const { depth, basis } = row;
			return [{ person, depth, basis, ...matchOf(row.personId) }];
		}),
	};
}

/**
 * 单看一个人在这次搜索里的结论与依据，与名单上那一行同一算法。
 * 他可能不在当前加载的名单里：排到了后面，或重新核验后换到了另一份。不再是候选人时为 null。
 */
export async function personMatch(
	store: DbExecutor,
	spec: SearchSpec,
	filters: SearchFilters,
	personId: string,
): Promise<Match | null> {
	const roles = rolesOf(spec);
	if (criteria(spec).length === 0 && roles.claims.length === 0) return null;
	const ready = await readyIn(store, spec, [personId]);
	if (ready.problems.some(Boolean)) return null;
	const found = await restricted(store, () =>
		evaluate(store, ready, roles, filters, [personId]),
	);
	if (found.kind !== "ranked" || found.queue.length === 0) return null;
	const matchOf = await matchesOf(
		store,
		ready,
		found.facts,
		spec,
		roles,
		filters,
		[personId],
	);
	return matchOf(personId);
}

type ConditionProbe = {
	id: string;
	people: number | null;
	problem: string | null;
};

type ProbeResult = {
	conditions: ConditionProbe[];
	total: number | null;
	/** 人或经历太多、列不出名单的原因；这时 total 为空，不是没有人。 */
	overflow: Overflow | null;
	/** 每条单独都跑得动、合起来没跑成的原因。 */
	problem: string | null;
};

export async function probe(
	spec: SearchSpec,
	rootTurnId: string,
): Promise<ProbeResult> {
	const roles = rolesOf(spec);
	return withCorpusSnapshot(chainScope(rootTurnId), async (store) => {
		const ready = await readyIn(store, spec);
		const counts = await eachSelected<number>(
			store,
			ready.all,
			sql`count(distinct s.person_id)::int`,
		);
		const conditions = spec.conditions.map((c, i): ConditionProbe => {
			const n = counts[i];
			return {
				id: c.id,
				people: n && "value" in n ? n.value : null,
				problem:
					ready.problems[i]?.text ?? (n && "problem" in n ? n.problem : null),
			};
		});
		if (conditions.some((c) => c.problem !== null) || active(roles) === 0)
			return { conditions, total: null, overflow: null, problem: null };
		const tried = await attempted(store, () =>
			evaluate(store, ready, roles, {}),
		);
		if ("problem" in tried)
			return { conditions, total: null, overflow: null, ...tried };
		const found = tried.value;
		return found.kind === "ranked"
			? {
					conditions,
					total: found.queue.length,
					overflow: null,
					problem: null,
				}
			: { conditions, total: null, overflow: found, problem: null };
	});
}

export function withSearchFacts<T>(
	spec: SearchSpec,
	scope: Scope,
	read: (
		store: DbExecutor,
		ranked: readonly { personId: string }[],
		facts: readonly Fact[],
	) => Promise<T>,
) {
	return withCorpusSnapshot(scope, async (store) => {
		const ready = await readyIn(store, spec);
		if (ready.problems.some(Boolean)) return null;
		const found = await restricted(store, () =>
			evaluate(store, ready, rolesOf(spec), {}),
		);
		if (found.kind !== "ranked") return null;
		return read(store, found.queue, found.facts);
	});
}

type ConditionSelection = {
	id: string;
	selected: string[] | null;
	problem: string | null;
};

export async function selection(
	spec: SearchSpec,
): Promise<ConditionSelection[]> {
	return withCorpusSnapshot(chainScope(null), async (store) => {
		const ready = await readyIn(store, spec);
		const lists = await eachSelected<string[]>(
			store,
			ready.all,
			sql`coalesce(array_agg(concat_ws(':', s.person_id, s.id)), '{}')`,
		);
		return spec.conditions.map((c, i) => {
			const n = lists[i];
			return {
				id: c.id,
				selected: n && "value" in n ? n.value.sort() : null,
				problem:
					ready.problems[i]?.text ?? (n && "problem" in n ? n.problem : null),
			};
		});
	});
}

type ConditionProblem = { text: string; disabledModule?: ModuleId };

/** 与条件表逐条对应：停用的与不能执行的位置为 null。 */
class Ready {
	private readonly byCondition: ReadonlyMap<QueryCondition, Compiled>;

	constructor(
		readonly all: readonly (Compiled | null)[],
		readonly problems: readonly (ConditionProblem | null)[],
	) {
		this.byCondition = new Map(
			all.flatMap((one) => (one ? [[one.condition, one]] : [])),
		);
	}

	readonly of = (c: QueryCondition): Compiled => {
		const one = this.byCondition.get(c);
		if (!one) throw new Error(`条件「${c.label}」没有准备好`);
		return one;
	};
}

/** 在应用角色下备好每条条件：编译判断、找出命中的段、读已有结论。之后的查询都在只读角色下执行。 */
async function readyIn(
	store: DbExecutor,
	spec: SearchSpec,
	personIds?: readonly string[],
): Promise<Ready> {
	const problems: (ConditionProblem | null)[] = spec.conditions.map(() => null);
	const wheres = spec.conditions.map((c, cond) => {
		if (c.off) return null;
		const compiled = compilePredicate(effectivePredicate(c), scopeOf(c));
		if (compiled.ok) return compiled.sql;
		problems[cond] = {
			text: compiled.problem,
			disabledModule: compiled.disabledModule,
		};
		return null;
	});
	const sought = spec.conditions.flatMap(({ seek }, cond) =>
		seek && wheres[cond] ? [{ cond, seek }] : [],
	);
	const matched = await matchedPhrasesIn(
		store,
		sought.map((s) => s.seek),
		personIds,
	);
	const seeking = sought.flatMap(({ cond, seek }, at): Seeking[] => {
		const phrases = matched[at];
		if (!phrases) return [];
		if ("problem" in phrases) {
			problems[cond] = { text: phrases.problem };
			return [];
		}
		return [{ cond, seek, phraseIds: phrases.phraseIds }];
	});
	const hits = await fetchHits(store, seeking, personIds);
	const verdicts = await fetchVerdicts(store, seeking, hits, personIds);
	const all = spec.conditions.map((condition, cond): Compiled | null => {
		const where = wheres[cond];
		if (!where || problems[cond]) return null;
		const { seek } = condition;
		return {
			condition,
			where,
			segments: !seek
				? SEGMENTS
				: seek.patterns.length === 0
					? EVERY_SEGMENT
					: listedSegments(hits.get(cond) ?? { cond, ...NO_HITS }),
			verdicts: verdicts.get(cond) ?? new Map(),
		};
	});
	return new Ready(all, problems);
}

type Attempt<T> = { value: T } | { problem: string };

/** 在只读角色下试跑：条件写得不对或跑得太久说成一句问题，数据库自身的故障照常抛出。 */
async function attempted<T>(
	store: DbExecutor,
	run: () => Promise<T>,
): Promise<Attempt<T>> {
	try {
		return { value: await restricted(store, run) };
	} catch (error) {
		const problem = sandboxProblem(error);
		if (problem === null) throw error;
		return { problem };
	}
}

async function eachSelected<T>(
	store: DbExecutor,
	conditions: readonly (Compiled | null)[],
	aggregate: SQL,
): Promise<(Attempt<T> | null)[]> {
	const out: (Attempt<T> | null)[] = [];
	for (const one of conditions)
		out.push(
			one &&
				(await attempted(store, async () => {
					const { rows } = await store.execute<{ v: T }>(
						sql`select ${aggregate} as v from (${selectedOf(one)}) s`,
					);
					return rows[0]?.v as T;
				})),
		);
	return out;
}

function selectedOf({ condition, where, segments }: Compiled): SQL {
	if (condition.from === "person")
		return sql`select p.person_id, null::int as id from person p where ${where}`;
	const selected = sql`select distinct e.person_id, e.id, e.months
		from ${segments} ${whereAll([where])}`;
	return condition.minMonths
		? sql`with s as (${selected})
			select s.person_id, s.id from s
			where s.person_id in (
				select person_id from s group by person_id having sum(months) >= ${condition.minMonths})`
		: sql`select s.person_id, s.id from (${selected}) s`;
}

export async function matchPerson(
	store: DbExecutor,
	spec: SearchSpec,
	person: string,
) {
	const roles = rolesOf(spec);
	if (!active(roles)) return null;
	const ready = await readyIn(store, spec, [person]);
	if (ready.problems.some(Boolean))
		throw new InvalidQueryError("关联搜索的条件无法执行");
	const found = await restricted(store, () =>
		evaluate(store, ready, roles, {}, [person]),
	);
	if (found.kind !== "ranked")
		throw new DomainError("候选人的经历超过搜索上限");
	const [row] = found.queue;
	if (!row || row.standing === "excluded") return null;
	const hits = new Set<QueryCondition>([
		...roles.gates,
		...roles.prefer.filter((_, i) => found.preferred[i]?.has(person)),
		...roles.claims.filter((_, i) => row.met[i]),
	]);
	const confirmed =
		row.standing === "confirmed" &&
		(row.status === "fit" || row.status === "neutral");
	return {
		status: confirmed ? ("matched" as const) : ("candidate" as const),
		labels: spec.conditions.filter((c) => hits.has(c)).map((c) => c.label),
	};
}
