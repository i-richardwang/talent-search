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
import { claimStatusOf, personStatusOf } from "#/kernel/search/verification";
import {
	BOOST_WEIGHT,
	borderlineFactor,
	DESCRIPTION_WEIGHT,
	ENGAGEMENT_FACTOR,
	matchFactor,
	RECENCY_HALF,
	TENURE_HALF,
	UNFIT_FACTOR,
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

function closer(a: Fact, b: Fact) {
	return matchWeight(a) - matchWeight(b);
}

function matchWeight(f: Fact) {
	const engagement =
		f.route === "description"
			? DESCRIPTION_WEIGHT
			: f.route === "skill"
				? ENGAGEMENT_FACTOR[f.engagement ?? "做过"]
				: 1;
	const factor =
		f.verdict === "fit"
			? matchFactor(f.matchScore)
			: f.verdict === "borderline"
				? borderlineFactor(f.matchScore)
				: f.verdict === "unfit"
					? UNFIT_FACTOR
					: 1;
	return engagement * factor;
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

/**
 * 一条主张对名次的贡献。谁在名单上看全部命中段（basisOf），与有没有核验结论无关；
 * 打分只看没被核验为不符的段，全部不符时 depth 为 null，依据仍报命中的段。
 */
function claimValue(claim: Claim, facts: Fact[] | undefined, now: Date) {
	if (!facts) return null;
	const recalled = basisOf(claim, facts);
	if (!recalled) return null;
	const scoring = facts.filter((f) => f.verdict !== "unfit");
	if (scoring.length === 0) return { depth: null, basis: recalled };
	const basis = tenureOf(scoring);
	const best = scoring.reduce(
		(max, fact) => Math.max(max, matchWeight(fact)),
		0,
	);
	return {
		depth:
			best *
			saturate(basis.months, TENURE_HALF) *
			decay(gapMonths(basis.endDate, now), RECENCY_HALF),
		basis,
	};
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

/**
 * 沉底与否和核验结论用同一套算法：必须项的命中段全部不符，或已确认踩中带判据的排除项（vetoed）。
 * 沉底的人排在所有人之后，depth 只在沉底的人之间比较。
 */
function measure(
	p: Person,
	claims: Claim[],
	preferred: readonly ReadonlySet<string>[],
	vetoed: ReadonlySet<string>,
	personId: string,
	now: Date,
) {
	let depth = 1;
	const basis: (ClaimBasis | null)[] = [];
	const statuses: Parameters<typeof personStatusOf>[0][number][] = claims.map(
		(claim, i) => ({
			mode: claim.mode,
			status: claimStatusOf((p.get(i) ?? []).map((f) => f.verdict)),
		}),
	);
	if (vetoed.has(personId)) statuses.push({ mode: "exclude", status: "fit" });
	for (const [i, claim] of claims.entries()) {
		const value = claimValue(claim, p.get(i), now);
		if (claim.mode === "must" && !value)
			throw new Error(`必须的主张 ${i} 没有证据却进了打分`);
		basis.push(value?.basis ?? null);
		if (claim.mode === "must") depth *= value?.depth ?? 0;
		else if (value?.depth) depth *= 1 + BOOST_WEIGHT * value.depth;
	}
	for (const set of preferred) if (set.has(personId)) depth *= 1 + BOOST_WEIGHT;
	return { depth, basis, rejected: personStatusOf(statuses) === "unfit" };
}

const keepAll = () => true;

function keeps(f: SearchFilters, except?: DimKey) {
	const keys = DIM_KEYS.filter((key) => key !== except && f[key] !== undefined);
	return keys.length
		? (x: PopulationFact) => keys.every((key) => dimMatches(key, f[key], x))
		: keepAll;
}

function facetRows<K extends DimKey, F extends PopulationFact>(
	facts: readonly F[],
	key: K,
	filters: SearchFilters,
	qualifies: (person: readonly F[]) => boolean,
): Facet<K>[] {
	const domain = tally(facts, key, keepAll, qualifies);
	const keep = keeps(filters, key);
	const live = keep === keepAll ? domain : tally(facts, key, keep, qualifies);
	return [...domain].map(([id, { value, rank }]) => ({
		value,
		n: live.get(id)?.n ?? 0,
		...(rank !== undefined && { rank }),
	}));
}

function tally<K extends DimKey, F extends PopulationFact>(
	facts: readonly F[],
	key: K,
	keep: (f: F) => boolean,
	qualifies: (person: readonly F[]) => boolean,
) {
	const byValue = new Map<
		string,
		{ value: DimUnit[K]; rank?: number; people: Map<string, F[]> }
	>();
	for (const f of facts) {
		if (!keep(f)) continue;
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

function computeFacets(
	facts: Fact[],
	claims: Claim[],
	filters: SearchFilters,
	modules: ModuleSet,
): Facets {
	const out = emptyFacets();
	for (const key of activeDimKeys(modules))
		fill(
			out,
			key,
			facetRows(facts, key, filters, (person) =>
				complete(byClaim(person), claims),
			),
		);
	return out;
}

/** 用 Object.assign 规避 TS 对 Facets 联合键直接赋值的类型限制。 */
function fill(out: Facets, key: DimKey, rows: Facet[]) {
	Object.assign(out, {
		[key]: rows.sort((a, b) => dimCompare(key, a, b)),
	});
}

function populationFacets(
	facts: PopulationFact[],
	filters: SearchFilters,
	modules: ModuleSet,
): Facets {
	const out = emptyFacets();
	for (const key of activeDimKeys(modules))
		fill(
			out,
			key,
			facetRows(facts, key, filters, () => true),
		);
	return out;
}

export type Ranked = {
	rejected: boolean;
	personId: string;
	depth: number;
	basis: (ClaimBasis | null)[];
};

/** 同分按 personId 稳定破平，保证增大 limit 翻页时前缀不变。 */
function byDepth(a: Ranked, b: Ranked) {
	return (
		Number(a.rejected) - Number(b.rejected) ||
		b.depth - a.depth ||
		a.personId.localeCompare(b.personId)
	);
}

export function order(
	facts: Fact[],
	population: PopulationFact[],
	claims: Claim[],
	filters: SearchFilters,
	now: Date,
	preferred: readonly ReadonlySet<string>[] = [],
	vetoed: ReadonlySet<string> = new Set(),
): Ranked[] {
	const ranked: Ranked[] = [];
	const evidence = bucket(facts, keeps(filters));
	const candidates = new Set(
		population.filter(keeps(filters)).map((row) => row.personId),
	);
	for (const personId of candidates) {
		const p = evidence.get(personId) ?? new Map<number, Fact[]>();
		if (!complete(p, claims)) continue;
		ranked.push({
			personId,
			...measure(p, claims, preferred, vetoed, personId, now),
		});
	}
	return ranked.sort(byDepth);
}

export function rank(
	facts: Fact[],
	population: PopulationFact[],
	claims: Claim[],
	filters: SearchFilters,
	now: Date,
	modules: ModuleSet,
	preferred: readonly ReadonlySet<string>[] = [],
	vetoed: ReadonlySet<string> = new Set(),
): {
	ranked: Ranked[];
	facets: Facets;
	total: number;
} {
	const ranked = order(
		facts,
		population,
		claims,
		filters,
		now,
		preferred,
		vetoed,
	);
	return {
		ranked,
		facets: claims.some((claim) => claim.mode === "must")
			? computeFacets(facts, claims, filters, modules)
			: populationFacets(population, filters, modules),
		total: ranked.length,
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
