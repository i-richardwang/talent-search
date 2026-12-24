import {
	activeDimKeys,
	DIM_KEYS,
	type DimKey,
	type DimSource,
	type DimUnit,
	dimCompare,
	dimId,
	dimMatches,
	dimPicked,
	dimRank,
	dimValues,
	isMulti,
	type Picked,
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
	personStatusOf,
	personTier,
	type Reading,
	type Standing,
	standingOf,
	VERIFY_FRONTIER,
	type VerificationStatus,
} from "#/kernel/search/verification";
import {
	BOOST_WEIGHT,
	ENGAGEMENT_WEIGHT,
	RECENCY_HALF,
	ROUTE_WEIGHT,
	TENURE_HALF,
	UNSTATED_ENGAGEMENT,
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
	return route === "skill"
		? ENGAGEMENT_WEIGHT[engagement ?? UNSTATED_ENGAGEMENT]
		: ROUTE_WEIGHT[route];
}

/** 3：岗位、任职记录或主导的技能；2：做过的技能；1：只提到，或只写在原文、部门、公司名里。 */
function hitClassOf(fact: Pick<Fact, "route" | "engagement">): number {
	const weight = hitWeight(fact);
	if (weight >= ENGAGEMENT_WEIGHT.主导) return 3;
	return weight >= ENGAGEMENT_WEIGHT.做过 ? 2 : 1;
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

function complete(p: Person, claims: readonly Claim[]) {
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

/** 同一段经历最多同时命中几条必须项：一段里全做过，比分散在几段里拼起来更像要找的人。没有必须项时为 0。 */
function sameSegmentOf(
	claims: readonly Claim[],
	hits: readonly (readonly Fact[])[],
) {
	const covered = new Map<number, number>();
	for (const [i, claim] of claims.entries()) {
		if (claim.mode !== "must") continue;
		for (const id of new Set((hits[i] ?? []).map((f) => f.id)))
			covered.set(id, (covered.get(id) ?? 0) + 1);
	}
	return Math.max(0, ...covered.values());
}

/** 每个候选人在每条要读经历的排除项上的结论；没有这类排除项时为空。 */
export type Vetoes = ReadonlyMap<string, readonly ClaimStanding[]>;

function standingIn(claim: Claim, facts: readonly Fact[]): ClaimStanding {
	return claimStanding(
		claim.mode,
		facts.map(({ id, verdict, matchScore, months }) => ({
			experienceId: id,
			verdict,
			score: matchScore,
			months,
		})),
		claim.minMonths,
	);
}

/** 需要读经历才能判断的条件在这个人身上的结论；连命中的段都凑不够时长的加分项视同没有命中。 */
function standingsOf(
	p: Person,
	claims: readonly Claim[],
	vetoes: readonly ClaimStanding[] = [],
): ClaimStanding[] {
	return [
		...claims.flatMap((claim, i) => {
			if (!claim.seek.criterion) return [];
			const facts = p.get(i) ?? [];
			return [standingIn(claim, basisOf(claim, facts) ? facts : [])];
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
	// 去掉不符的段后不够时长的条件不算成立，不能再抬高深度。
	const holding = claims.map((claim, i) => {
		const facts = kept[i] ?? [];
		return basisOf(claim, facts) ? facts : [];
	});
	const strengths = (list: readonly (readonly Fact[])[]) =>
		list.map((facts) => (facts.length > 0 ? strengthOf(facts, now) : null));
	const bonus =
		(1 + BOOST_WEIGHT) ** preferred.filter((set) => set.has(personId)).length;
	const judged = standingsOf(p, claims, vetoes.get(personId));
	return {
		personId,
		standing: standingOf(judged),
		status: personStatusOf(judged),
		unsettled: needsVerification(judged),
		material: judged.some((c) => c.status !== "absent"),
		sameSegment: sameSegmentOf(claims, hits),
		hitClass: hitClassFor(claims, hits),
		prior: combined(claims, strengths(hits), bonus),
		tier: personTier(judged),
		score: personScore(judged),
		holdingSameSegment: sameSegmentOf(claims, holding),
		holdingHitClass: hitClassFor(claims, holding),
		depth: combined(claims, strengths(holding), bonus),
		// 依据只报没被判不符的段，时长不够时看得出差多少；全部不符时仍报命中的段，好让人看到凭什么入围。
		basis: hits.map((facts, i) => {
			const counted = kept[i]?.length ? kept[i] : facts;
			return counted.length > 0 ? tenureOf(counted) : null;
		}),
		met: claims.map((claim, i) =>
			claim.mode === "boost" && claim.seek.criterion
				? standingIn(claim, hits[i] ?? []).status === "fit"
				: (hits[i]?.length ?? 0) > 0,
		),
	};
}

const keepAll = () => true;

function activeKeys(f: SearchFilters, except?: DimKey) {
	return DIM_KEYS.filter((key) => key !== except && f[key] !== undefined);
}

function keeps(f: SearchFilters, except?: DimKey) {
	const keys = activeKeys(f, except);
	return keys.length
		? (x: PopulationFact) => keys.every((key) => dimMatches(key, f[key], x))
		: keepAll;
}

type Tally = Map<string, { value: DimUnit[DimKey]; rank?: number; n: number }>;

/** 把每个人的段按这一维的取值分开，逐个取值数有多少人算数。 */
function tally<F extends PopulationFact>(
	people: Iterable<readonly F[]>,
	key: DimKey,
	counts: (own: readonly F[]) => boolean,
): Tally {
	const out: Tally = new Map();
	for (const facts of people) {
		const own = new Map<
			string,
			{ value: DimUnit[DimKey]; rank?: number; facts: F[] }
		>();
		for (const f of facts)
			for (const value of dimValues(key, f)) {
				const id = dimId(key, value);
				const known = own.get(id);
				if (known) known.facts.push(f);
				else own.set(id, { value, rank: dimRank(key, f), facts: [f] });
			}
		for (const [id, { value, rank, facts }] of own) {
			if (!counts(facts)) continue;
			const known = out.get(id);
			if (known) known.n++;
			else out.set(id, { value, rank, n: 1 });
		}
	}
	return out;
}

/**
 * 各维各取值的人数，都从某一份确认名单里数：没选中的取值在去掉这一维后的名单里数「换成它还留得下的人」，
 * 选中的取值就在当前名单里数。
 * 有哪些取值可选另算：能多选的维，名单上的人哪段经历算数，那段的取值就可选，哪怕单选它一个人也留不下，
 * 几个取值合起来仍可能正好够时长；不然 HR 看不到该选什么。
 * 收窄筛选可能把没读完的段筛掉、让人得到确认，所以当前名单上的取值也要并进来，不能只看不筛选时有哪些。
 */
function censusOf<F extends PopulationFact>(
	facts: readonly F[],
	filters: SearchFilters,
	modules: ModuleSet,
	confirmed: (own: readonly F[]) => boolean,
	counted: (f: F) => boolean,
): Facets {
	const everyone = Map.groupBy(facts, (f) => f.personId);
	const lists = new Map<string, F[][]>();
	const listUnder = (except?: DimKey, on = filters) => {
		const id = activeKeys(on, except).join();
		let people = lists.get(id);
		if (!people) {
			const keep = keeps(on, except);
			people = [...everyone.values()].flatMap((all) => {
				const own = keep === keepAll ? all : all.filter(keep);
				return own.length > 0 && confirmed(own) ? [own] : [];
			});
			lists.set(id, people);
		}
		return people;
	};
	const current = listUnder();
	const out = emptyFacets();
	for (const key of activeDimKeys(modules)) {
		const others = listUnder(key);
		const offered = isMulti(key)
			? (own: readonly F[]) => own.some(counted)
			: confirmed;
		const rows: Tally = new Map();
		for (const people of new Set([listUnder(undefined, {}), others, current]))
			for (const [id, row] of tally(people, key, offered))
				if (!rows.has(id)) rows.set(id, { ...row, n: 0 });
		for (const [id, row] of tally(others, key, confirmed)) rows.set(id, row);
		// 选中的取值不走取值清单：手填的「经历时长至少 9 个月」不在预设的档位里，照样要数得到人。
		for (const value of dimPicked<DimKey>(filters[key])) {
			const id = dimId(key, value);
			const picked = (isMulti(key) ? [value] : value) as Picked[DimKey];
			const n = current.filter((own) =>
				own.some((f) => counted(f) && dimMatches(key, picked, f)),
			).length;
			const known = rows.get(id);
			if (known || n > 0) rows.set(id, { value, ...known, n });
		}
		const facet = [...rows.values()].map(({ value, n, rank }) => ({
			value,
			n,
			...(rank !== undefined && { rank }),
		}));
		// 用 Object.assign 规避 TS 对 Facets 联合键直接赋值的类型限制。
		Object.assign(out, {
			[key]: facet.sort((a, b) => dimCompare(key, a, b)),
		});
	}
	return out;
}

/** 只数名单上的人：不符与还没读完的人不进任何取值的计数。 */
export function facetsOf(
	{ facts, population, vetoes }: Pool,
	claims: readonly Claim[],
	filters: SearchFilters,
	modules: ModuleSet,
): Facets {
	const cleared = (own: readonly PopulationFact[]) =>
		standingOf(vetoes.get(own[0]?.personId ?? "") ?? []) === "confirmed";
	if (!claims.some((claim) => claim.mode === "must"))
		return censusOf(population, filters, modules, cleared, keepAll);
	return censusOf(
		facts,
		filters,
		modules,
		(own) => {
			const p = byClaim(own);
			const judged = standingsOf(p, claims, vetoes.get(own[0]?.personId ?? ""));
			return complete(p, claims) && standingOf(judged) === "confirmed";
		},
		(f) => f.verdict !== "unfit" && claims[f.claim]?.mode === "must",
	);
}

/** 一次检索取回的事实与已有结论，名单、分面、不符与待核验的人都只从它算出。 */
export type Pool = {
	facts: readonly Fact[];
	/** 没有必须项时按全体候选人数人头；有必须项时就是命中的段。 */
	population: readonly PopulationFact[];
	/** 满足各条偏好的人，与偏好逐条对应。 */
	preferred: readonly ReadonlySet<string>[];
	vetoes: Vetoes;
};

export type Ranked = {
	personId: string;
	standing: Standing;
	status: VerificationStatus;
	/** 还有条件没看全，值得接着核验。 */
	unsettled: boolean;
	/** 有经历可读：要读经历的条件里至少有一条命中了段。 */
	material: boolean;
	sameSegment: number;
	hitClass: number;
	/** 只由检索事实算出的强弱，不随核验结论变化。 */
	prior: number;
	tier: number;
	score: number | null;
	/** 去掉不符的段之后，单段最多同时命中的必须项数与档位，只用于确认名单排序。 */
	holdingSameSegment: number;
	holdingHitClass: number;
	/** 去掉不符的段之后的强弱，只在命中强度也相同时排先后。 */
	depth: number;
	basis: (ClaimBasis | null)[];
	/** 逐条主张成立与否：必须项够格才会在这里；要读经历的加分项须已确认符合。 */
	met: boolean[];
};

const byPersonId = (a: Ranked, b: Ranked) =>
	a.personId.localeCompare(b.personId);

/** 先看谁：只依据检索事实，核验到一半或重试时顺序都不变。没有经历可读的人排在最后，不占核验的位置。 */
function inQueue(a: Ranked, b: Ranked) {
	return (
		Number(b.material) - Number(a.material) ||
		b.sameSegment - a.sameSegment ||
		b.hitClass - a.hitClass ||
		b.prior - a.prior ||
		byPersonId(a, b)
	);
}

/**
 * 名单先后：先看核验给的分数与结论，再看同一段里凑齐了几条必须项、写在哪一处，时长与近因最后才比。
 * 没有分数的在后；最后按编号，增大 limit 时前缀不变。
 */
function inRoster(a: Ranked, b: Ranked) {
	return (
		(b.score ?? -1) - (a.score ?? -1) ||
		b.tier - a.tier ||
		b.holdingSameSegment - a.holdingSameSegment ||
		b.holdingHitClass - a.holdingHitClass ||
		b.depth - a.depth ||
		byPersonId(a, b)
	);
}

/** 按核验先后排好的全部候选人：谁在里面、谁在前面都与核验结论无关。 */
export function queueOrder(
	{ facts, population, preferred, vetoes }: Pool,
	claims: readonly Claim[],
	filters: SearchFilters,
	now: Date,
): Ranked[] {
	const keep = keeps(filters);
	const evidence = Map.groupBy(facts.filter(keep), (f) => f.personId);
	const candidates = new Set(population.filter(keep).map((f) => f.personId));
	const queue: Ranked[] = [];
	for (const personId of candidates) {
		const p = byClaim(evidence.get(personId) ?? []);
		if (complete(p, claims))
			queue.push(measure(personId, p, claims, preferred, vetoes, now));
	}
	return queue.sort(inQueue);
}

/** 名单、不符的人与核验进度，全部由核验先后那一份分出来。 */
export function rosterOf(queue: readonly Ranked[]): {
	roster: Ranked[];
	excluded: Ranked[];
	reading: Reading;
} {
	const standing = (wanted: Standing) =>
		queue.filter((r) => r.standing === wanted);
	const unsettled = (rows: readonly Ranked[]) =>
		rows.filter((r) => r.unsettled).length;
	const frontier = queue.slice(0, VERIFY_FRONTIER);
	const excluded = standing("excluded");
	return {
		roster: standing("confirmed").sort(inRoster),
		excluded,
		reading: {
			excluded: excluded.length,
			unread: standing("unread").length,
			remaining: unsettled(queue),
			frontier: frontier.length,
			frontierUnread: unsettled(frontier),
		},
	};
}

const PER_CLAIM = "\u0001";

export function pageEvidence(
	facts: readonly Fact[],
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
