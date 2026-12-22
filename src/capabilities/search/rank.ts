import {
	activeDimKeys,
	DIM_KEYS,
	type DimKey,
	type DimSource,
	type DimUnit,
	dimCompare,
	dimId,
	dimMatches,
	dimRank,
	dimValues,
	type Facet,
} from "#/kernel/dimensions";
import type { Engagement } from "#/kernel/engagement";
import type { ExperienceType, Route } from "#/kernel/experience";
import type { ModuleSet } from "#/kernel/modules";
import type { SearchFilters } from "#/kernel/search/params";
import type { Claim } from "#/kernel/search/query";
import {
	type ClaimBasis,
	type Evidence,
	emptyFacets,
	type Facets,
} from "#/kernel/search/result";
import {
	type ClaimStanding,
	claimStanding,
	needsVerification,
	personScore,
	personTier,
	type Reading,
	type Standing,
	standingOf,
	VERIFY_FRONTIER,
} from "#/kernel/search/verification";
import {
	BOOST_WEIGHT,
	DESCRIPTION_WEIGHT,
	ENGAGEMENT_FACTOR,
	RECENCY_HALF,
	TENURE_HALF,
} from "#/kernel/search/weights";

export type PopulationFact = DimSource & { personId: string };

export type Fact = PopulationFact &
	Pick<Evidence, "verdict" | "matchScore" | "quote" | "reason"> & {
		months: number;
		kind: "internal" | "external";
		experienceType: ExperienceType;
		id: number;
		claim: number;
		route: Route;
		phrase: string | null;
		engagement: Engagement | null;
		endDate: string | null;
	};

/** 只由检索事实决定的命中强度，不看核验结论。 */
function hitWeight({ route, engagement }: Pick<Fact, "route" | "engagement">) {
	if (route === "description") return DESCRIPTION_WEIGHT;
	return route === "skill" ? ENGAGEMENT_FACTOR[engagement ?? "做过"] : 1;
}

/** 3：岗位、任职或主导的技能；2：做过的技能；1：只提到，或只在原文里写着。 */
function hitClassOf({ route, engagement }: Fact): number {
	if (route === "description") return 1;
	if (route !== "skill" || engagement === "主导") return 3;
	return engagement === "提到" ? 1 : 2;
}

const VERDICT_RANK = { fit: 3, borderline: 2, unfit: 0 } as const;

/** 同一人名下的证据：结论好的在前，未核验的排在不符之前，同档看分数，再看命中强度。 */
function closer(a: Fact, b: Fact) {
	const rankOf = (f: Fact) => (f.verdict ? VERDICT_RANK[f.verdict] : 1);
	return (
		rankOf(a) - rankOf(b) ||
		(a.matchScore ?? 0) - (b.matchScore ?? 0) ||
		hitWeight(a) - hitWeight(b)
	);
}

/** 值域 [0, 1) 的饱和曲线，避免超长时长压平区分度。 */
function saturate(x: number, half: number) {
	return x / (x + half);
}

function decay(x: number, half: number) {
	return half / (half + x);
}

export function gapMonths(endDate: string | null, now: Date) {
	if (!endDate) return 0;
	const match = /^(\d{4})-(\d{2})/.exec(endDate);
	if (!match) throw new Error(`无效结束日期：${endDate}`);
	const year = Number(match[1]);
	const month = Number(match[2]) - 1;
	const m = (now.getFullYear() - year) * 12 + (now.getMonth() - month);
	return m > 0 ? m : 0;
}

/** 命中强度乘以时长与近因；同一条主张只取最强的一次命中，时长按全部段累计。 */
function strengthOf(facts: readonly Fact[], now: Date) {
	const { months, endDate } = tenureOf(facts);
	return (
		Math.max(...facts.map(hitWeight)) *
		saturate(months, TENURE_HALF) *
		decay(gapMonths(endDate, now), RECENCY_HALF)
	);
}

/** 同一段有几条说法命中时月份和段数都只算一次。 */
function tenureOf(facts: readonly Fact[]): ClaimBasis {
	const seen = new Set<number>();
	let months = 0;
	let endDate: string | null | undefined;
	for (const f of facts) {
		if (seen.has(f.id)) continue;
		seen.add(f.id);
		months += f.months;
		if (f.endDate === null) endDate = null;
		else if (endDate !== null && (!endDate || f.endDate > endDate))
			endDate = f.endDate;
	}
	return { segments: seen.size, months, endDate: endDate ?? null };
}

function basisOf(claim: Claim, facts: readonly Fact[]): ClaimBasis | null {
	if (facts.length === 0) return null;
	const basis = tenureOf(facts);
	return claim.minMonths && basis.months < claim.minMonths ? null : basis;
}

type Person = Map<number, Fact[]>;

function addFact(p: Person, f: Fact) {
	const list = p.get(f.claim);
	if (list) list.push(f);
	else p.set(f.claim, [f]);
}

function byClaim(facts: readonly Fact[]): Person {
	const p: Person = new Map();
	for (const f of facts) addFact(p, f);
	return p;
}

function bucket(facts: Fact[], keep: (f: Fact) => boolean) {
	const byEmp = new Map<string, Person>();
	for (const f of facts) {
		if (!keep(f)) continue;
		let p = byEmp.get(f.personId);
		if (!p) {
			p = new Map();
			byEmp.set(f.personId, p);
		}
		addFact(p, f);
	}
	return byEmp;
}

function complete(p: Person, claims: Claim[]) {
	for (const [i, claim] of claims.entries()) {
		if (claim.mode !== "must") continue;
		if (!basisOf(claim, p.get(i) ?? [])) return false;
	}
	return true;
}

/** 必须项相乘、加分项上浮；一段也没有时必须项归零、加分项不加。 */
function combined(
	claims: readonly Claim[],
	strengths: readonly (number | null)[],
	bonus: number,
) {
	return claims.reduce((product, { mode }, i) => {
		const strength = strengths[i] ?? 0;
		return product * (mode === "must" ? strength : 1 + BOOST_WEIGHT * strength);
	}, bonus);
}

/** 必须项里最弱的一条决定档位；没有必须项时看加分项里最强的一条，都没有为 0。 */
function hitClassFor(
	claims: readonly Claim[],
	hits: readonly (readonly Fact[])[],
) {
	const classes = (mode: Claim["mode"]) =>
		claims.flatMap((claim, i) =>
			claim.mode === mode
				? [Math.max(0, ...(hits[i] ?? []).map(hitClassOf))]
				: [],
		);
	const musts = classes("must");
	return musts.length > 0
		? Math.min(...musts)
		: Math.max(0, ...classes("boost"));
}

/** 每个候选人在每条要读经历的排除项上的结论；没有这类排除项时为空。 */
export type Vetoes = ReadonlyMap<string, readonly ClaimStanding[]>;

const NO_VETOES: Vetoes = new Map();

/** 需要读经历才能判断的条件在这个人身上的结论；累计时长不够的加分项视同没有命中。 */
function standingsOf(
	p: Person,
	claims: readonly Claim[],
	vetoes: readonly ClaimStanding[] = [],
): ClaimStanding[] {
	return [
		...claims.flatMap((claim, i) => {
			if (!claim.seek.criterion) return [];
			const facts = p.get(i) ?? [];
			return [
				claimStanding(
					claim.mode,
					basisOf(claim, facts)
						? facts.map(({ verdict, matchScore }) => ({
								verdict,
								score: matchScore,
							}))
						: [],
				),
			];
		}),
		...vetoes,
	];
}

function measure(
	personId: string,
	p: Person,
	claims: readonly Claim[],
	preferred: readonly ReadonlySet<string>[],
	vetoes: Vetoes,
	now: Date,
): Ranked {
	const hits = claims.map((claim, i) => {
		const facts = p.get(i) ?? [];
		return basisOf(claim, facts) ? facts : [];
	});
	const kept = hits.map((facts) => facts.filter((f) => f.verdict !== "unfit"));
	const strengths = (list: readonly (readonly Fact[])[]) =>
		list.map((facts) => (facts.length > 0 ? strengthOf(facts, now) : null));
	const bonus =
		(1 + BOOST_WEIGHT) ** preferred.filter((set) => set.has(personId)).length;
	const judged = standingsOf(p, claims, vetoes.get(personId));
	return {
		personId,
		standing: standingOf(judged),
		unsettled: needsVerification(judged),
		hitClass: hitClassFor(claims, hits),
		prior: combined(claims, strengths(hits), bonus),
		tier: personTier(judged),
		score: personScore(judged),
		depth: combined(claims, strengths(kept), bonus),
		// 依据报没被判不符的段；全部不符时仍报命中的段，好让人看到凭什么入围。
		basis: hits.map((facts, i) => {
			const counted = kept[i]?.length ? kept[i] : facts;
			return counted.length > 0 ? tenureOf(counted) : null;
		}),
	};
}

const keepAll = () => true;

function keeps(f: SearchFilters, except?: DimKey) {
	const keys = DIM_KEYS.filter((key) => key !== except && f[key] !== undefined);
	return keys.length
		? (x: PopulationFact) => keys.every((key) => dimMatches(key, f[key], x))
		: keepAll;
}

type Keep = (f: PopulationFact) => boolean;

/** 一个人算不算进某个取值：先得整个人在这样筛出的名单上，再看落在这个取值上的那些段。 */
type Census<F> = {
	listed: (keep: Keep) => (personId: string) => boolean;
	qualifies: (person: readonly F[]) => boolean;
};

function facetRows<K extends DimKey, F extends PopulationFact>(
	facts: readonly F[],
	key: K,
	filters: SearchFilters,
	census: Census<F>,
): Facet<K>[] {
	const domain = tally(facts, key, keepAll, census);
	const keep = keeps(filters, key);
	const live = keep === keepAll ? domain : tally(facts, key, keep, census);
	return [...domain].map(([id, { value, rank }]) => ({
		value,
		n: live.get(id)?.n ?? 0,
		...(rank !== undefined && { rank }),
	}));
}

function tally<K extends DimKey, F extends PopulationFact>(
	facts: readonly F[],
	key: K,
	keep: Keep,
	{ listed, qualifies }: Census<F>,
) {
	const onList = listed(keep);
	const byValue = new Map<
		string,
		{ value: DimUnit[K]; rank?: number; people: Map<string, F[]> }
	>();
	for (const f of facts) {
		if (!keep(f) || !onList(f.personId)) continue;
		for (const value of dimValues(key, f)) {
			const id = dimId(key, value);
			let bucket = byValue.get(id);
			if (!bucket) {
				bucket = { value, rank: dimRank(key, f), people: new Map() };
				byValue.set(id, bucket);
			}
			const list = bucket.people.get(f.personId);
			if (list) list.push(f);
			else bucket.people.set(f.personId, [f]);
		}
	}
	const out = new Map<
		string,
		{ value: DimUnit[K]; rank?: number; n: number }
	>();
	for (const [id, bucket] of byValue) {
		let n = 0;
		for (const person of bucket.people.values()) if (qualifies(person)) n++;
		if (n > 0) out.set(id, { value: bucket.value, rank: bucket.rank, n });
	}
	return out;
}

/** 用 Object.assign 规避 TS 对 Facets 联合键直接赋值的类型限制。 */
function fill(out: Facets, key: DimKey, rows: Facet[]) {
	Object.assign(out, {
		[key]: rows.sort((a, b) => dimCompare(key, a, b)),
	});
}

/** 只数名单上的人：不符与还没读完的人不进任何取值的计数。 */
function facetsOf<F extends PopulationFact>(
	facts: readonly F[],
	filters: SearchFilters,
	modules: ModuleSet,
	census: Census<F>,
): Facets {
	const out = emptyFacets();
	for (const key of activeDimKeys(modules))
		fill(out, key, facetRows(facts, key, filters, census));
	return out;
}

export type Ranked = {
	personId: string;
	standing: Standing;
	/** 还有条件没看全，值得接着核验。 */
	unsettled: boolean;
	hitClass: number;
	/** 只由检索事实算出的强弱，不随核验结论变化。 */
	prior: number;
	tier: number;
	score: number | null;
	/** 去掉不符的段之后的强弱，只用来给同分的人排先后。 */
	depth: number;
	basis: (ClaimBasis | null)[];
};

const byPersonId = (a: Ranked, b: Ranked) =>
	a.personId.localeCompare(b.personId);

/** 先看谁：只依据检索事实，核验到一半或重试时顺序都不变。 */
function inQueue(a: Ranked, b: Ranked) {
	return b.hitClass - a.hitClass || b.prior - a.prior || byPersonId(a, b);
}

/** 名单先后：结论、分数、强弱依次比较，最后按编号，增大 limit 时前缀不变。 */
function inRoster(a: Ranked, b: Ranked) {
	return (
		b.tier - a.tier ||
		(b.score ?? 0) - (a.score ?? 0) ||
		b.depth - a.depth ||
		byPersonId(a, b)
	);
}

/** 按核验先后排好的全部候选人，与核验结论无关。 */
export function queueOrder(
	facts: Fact[],
	population: readonly PopulationFact[],
	claims: Claim[],
	filters: SearchFilters,
	now: Date,
	preferred: readonly ReadonlySet<string>[] = [],
	vetoes: Vetoes = NO_VETOES,
): Ranked[] {
	const evidence = bucket(facts, keeps(filters));
	const candidates = new Set(
		population.filter(keeps(filters)).map((row) => row.personId),
	);
	const queue: Ranked[] = [];
	for (const personId of candidates) {
		const p = evidence.get(personId) ?? new Map<number, Fact[]>();
		if (complete(p, claims))
			queue.push(measure(personId, p, claims, preferred, vetoes, now));
	}
	return queue.sort(inQueue);
}

/** 已确认的人按名单先后排好。 */
export function rosterOrder(queue: readonly Ranked[]): Ranked[] {
	return queue.filter((r) => r.standing === "confirmed").sort(inRoster);
}

export type RankedPool = {
	/** 全部候选人，按核验先后。 */
	queue: Ranked[];
	roster: Ranked[];
	excluded: Ranked[];
	reading: Reading;
	facets: Facets;
};

export function rank(
	facts: Fact[],
	population: PopulationFact[],
	claims: Claim[],
	filters: SearchFilters,
	now: Date,
	modules: ModuleSet,
	preferred: readonly ReadonlySet<string>[] = [],
	vetoes: Vetoes = NO_VETOES,
): RankedPool {
	const queue = queueOrder(
		facts,
		population,
		claims,
		filters,
		now,
		preferred,
		vetoes,
	);
	const frontier = queue.slice(0, VERIFY_FRONTIER);
	const excluded = queue.filter((r) => r.standing === "excluded");
	// 只有加分项要读经历时人人都在名单上，没看全的按还有加分项没读完的人数报。
	const constrained =
		vetoes.size > 0 ||
		claims.some((c) => c.mode === "must" && c.seek.criterion);
	const unread = queue.filter((r) =>
		constrained ? r.standing === "unread" : r.unsettled,
	);
	const confirmed = (personId: string, p: Person) =>
		!constrained ||
		standingOf(standingsOf(p, claims, vetoes.get(personId))) === "confirmed";
	const listed = (keep: Keep) => {
		if (!constrained) return () => true;
		const evidence = bucket(facts, keep);
		const known = new Map<string, boolean>();
		return (personId: string) => {
			let on = known.get(personId);
			if (on === undefined) {
				on = confirmed(personId, evidence.get(personId) ?? new Map());
				known.set(personId, on);
			}
			return on;
		};
	};
	return {
		queue,
		roster: rosterOrder(queue),
		excluded,
		reading: {
			excluded: excluded.length,
			unread: unread.length,
			frontier: frontier.length,
			frontierUnread: frontier.filter((r) => r.unsettled).length,
		},
		facets: claims.some((claim) => claim.mode === "must")
			? facetsOf(facts, filters, modules, {
					listed,
					qualifies: (person) => {
						const p = byClaim(person);
						return (
							complete(p, claims) && confirmed(person[0]?.personId ?? "", p)
						);
					},
				})
			: facetsOf(population, filters, modules, {
					listed,
					qualifies: () => true,
				}),
	};
}

const PER_CLAIM = "\u0001";

export function pageEvidence(
	facts: Fact[],
	claims: readonly Claim[],
	filters: SearchFilters,
	personIds: Set<string>,
): Map<string, Fact[]> {
	const keep = keeps(filters);
	const byKey = new Map<string, { personId: string; facts: Fact[] }>();
	for (const f of facts) {
		if (!personIds.has(f.personId) || !keep(f)) continue;
		const k = f.personId + PER_CLAIM + f.claim;
		const bucket = byKey.get(k);
		if (bucket) bucket.facts.push(f);
		else byKey.set(k, { personId: f.personId, facts: [f] });
	}
	const out = new Map<string, Fact[]>();
	for (const { personId, facts: list } of byKey.values()) {
		const claim = claims[list[0]?.claim ?? -1];
		if (!claim || !basisOf(claim, list)) continue;
		list.sort((a, b) => closer(b, a) || b.months - a.months || a.id - b.id);
		const acc = out.get(personId) ?? [];
		acc.push(...list);
		out.set(personId, acc);
	}
	for (const list of out.values())
		list.sort(
			(a, b) => a.claim - b.claim || closer(b, a) || b.months - a.months,
		);
	return out;
}
