import {
	EXPERIENCE_TYPE_NAMES,
	EXPERIENCE_TYPES,
	type ExperienceType,
	isExperienceType,
} from "#/lib/experience";
import { duration } from "#/lib/format";
import { type ModuleId, type ModuleSet, moduleActive } from "#/lib/modules";
import { STATUS_FIELD } from "#/lib/person-status";
import { boundedText } from "./text";
import { MIN_MONTHS_BUCKETS } from "./weights";

/** 二级序列名称可能跨一级重名，因此序列取值必须同时包含一级和二级。 */
type SeqPick = { l1: string; l2: string };

export type DimUnit = {
	talentType: string;
	touchIntent: string;
	touchRecency: string;
	seq: SeqPick;
	level: string;
	kind: "internal" | "external";
	experienceType: ExperienceType;
	minMonths: number;
	companyTag: string;
	industry: string;
	skill: string;
	recruitment: string;
	education: string;
	schoolTier: string;
	overseas: string;
};

export type DimKey = keyof DimUnit;

const MULTI_KEYS = [
	"talentType",
	"touchIntent",
	"touchRecency",
	"seq",
	"level",
	"experienceType",
	"companyTag",
	"industry",
	"skill",
	"recruitment",
	"education",
	"schoolTier",
	"overseas",
] as const;
type MultiKey = (typeof MULTI_KEYS)[number];

export function isMulti(key: DimKey): boolean {
	return (MULTI_KEYS as readonly string[]).includes(key);
}

export type Picked = {
	[K in DimKey]?: K extends MultiKey ? DimUnit[K][] : DimUnit[K];
};

export type DimSource = {
	talentType?: string;
	touchIntent?: string | null;
	touchRecency?: string | null;
	months: number | null;
	seqL1: string | null;
	seqL2: string | null;
	companyTag: string | null;
	mainIndustries: string[];
	skills: string[];
	kind: "internal" | "external" | null;
	experienceType: ExperienceType | null;
	level: string;
	levelRank: number | null;
	recruitment: string;
	education: string;
	educationRank: number | null;
	schoolTier: string;
	overseas: string | null;
};

export type Facet<K extends DimKey = DimKey> = {
	value: DimUnit[K];
	n: number;
	rank?: number;
};

type Match<K extends DimKey> =
	| {
			match: "set";
			values: (fact: DimSource) => DimUnit[K][];
			rank?: (fact: DimSource) => number | null;
	  }
	| { match: "atLeast"; measure: (fact: DimSource) => number | null };

type Dimension<K extends DimKey> = Match<K> & {
	label: string;
	/** 仅在该模块启用时参与筛选与分面。 */
	module?: ModuleId;
	id: (value: DimUnit[K]) => string;
	option: (value: DimUnit[K]) => string;
	text?: (value: DimUnit[K]) => string;
	parse: (raw: unknown) => Picked[K];
	compare: (a: Facet<K>, b: Facet<K>) => number;
};

/** 单维筛选最多允许选中的项数，用于限制手拼 URL 与内存遍历开销。 */
export const FILTER_LIST_MAX = 64;

export function textList(input: unknown): string[] | undefined {
	if (!Array.isArray(input)) return undefined;
	const out = [
		...new Set(
			input.map(boundedText).filter((v): v is string => v !== undefined),
		),
	].slice(0, FILTER_LIST_MAX);
	return out.length > 0 ? out : undefined;
}

/** 复合 ID 分隔符，避开序列名中可能出现的 "/" 等常规字符。 */
const SEP = "\u0001";

export const NOT_A_VALUE = ["未知"] as const;

export function overseasValue(abroad: boolean | null): string | null {
	return abroad === null ? null : abroad ? "是" : "否";
}

const byRank = (
	a: { value: string; rank?: number },
	b: { value: string; rank?: number },
) =>
	(a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY) ||
	a.value.localeCompare(b.value, "zh-Hans-CN");

const byCountThenValue = (
	a: { value: string; n: number },
	b: { value: string; n: number },
) => b.n - a.n || a.value.localeCompare(b.value, "zh-Hans-CN");

function plain(label: string, column: (fact: DimSource) => string | null) {
	const isValue = (v: string | null): v is string =>
		Boolean(v) && !(NOT_A_VALUE as readonly string[]).includes(v as string);
	return {
		label,
		match: "set" as const,
		values: (fact: DimSource) => {
			const value = column(fact);
			return isValue(value) ? [value] : [];
		},
		id: (v: string) => v,
		option: (v: string) => v,
		parse: (raw: unknown) => {
			const values = textList(raw)?.filter(isValue);
			return values && values.length > 0 ? values : undefined;
		},
		compare: byCountThenValue,
	};
}

export const KIND_NAMES = {
	internal: "公司内经历",
	external: "外部经历",
} as const;

/** 键序即筛选栏展示顺序。 */
export const DIMENSIONS: { [K in DimKey]: Dimension<K> } = {
	talentType: {
		...plain(STATUS_FIELD.talentType, (f) => f.talentType ?? null),
		module: "pool",
	},
	touchIntent: {
		...plain(STATUS_FIELD.intent, (f) => f.touchIntent ?? null),
		module: "pool",
	},
	touchRecency: {
		...plain(STATUS_FIELD.lastTouched, (f) => f.touchRecency ?? null),
		module: "pool",
	},
	seq: {
		label: "序列",
		match: "set",
		values: (f) => (f.seqL1 && f.seqL2 ? [{ l1: f.seqL1, l2: f.seqL2 }] : []),
		id: (v) => v.l1 + SEP + v.l2,
		option: (v) => `${v.l1} · ${v.l2}`,
		parse: (raw) => {
			if (!Array.isArray(raw)) return undefined;
			const out: SeqPick[] = [];
			for (const item of raw.slice(0, FILTER_LIST_MAX)) {
				const pick = (item ?? {}) as Record<string, unknown>;
				const l1 = boundedText(pick.l1);
				const l2 = boundedText(pick.l2);
				if (l1 && l2 && !out.some((s) => s.l1 === l1 && s.l2 === l2))
					out.push({ l1, l2 });
			}
			return out.length > 0 ? out : undefined;
		},
		compare: (a, b) =>
			b.n - a.n ||
			a.value.l1.localeCompare(b.value.l1, "zh-Hans-CN") ||
			a.value.l2.localeCompare(b.value.l2, "zh-Hans-CN"),
	},

	level: {
		...plain("职级", (f) => f.level),
		text: (v) => `当前职级 · ${v}`,
		rank: (f) => f.levelRank,
		compare: byRank,
	},

	kind: {
		label: "经历来源",
		match: "set",
		values: (f) => (f.kind === null ? [] : [f.kind]),
		id: (v) => v,
		option: (v) => KIND_NAMES[v],
		parse: (raw) =>
			raw === "internal" || raw === "external" ? raw : undefined,
		compare: (a, b) => b.n - a.n || a.value.localeCompare(b.value),
	},

	experienceType: {
		label: "经历类型",
		match: "set",
		values: (f) => (f.experienceType === null ? [] : [f.experienceType]),
		id: (v) => v,
		option: (v) => EXPERIENCE_TYPE_NAMES[v],
		parse: (raw) => {
			const values = textList(raw)?.filter(isExperienceType);
			return values && values.length > 0 ? values : undefined;
		},
		compare: (a, b) =>
			EXPERIENCE_TYPES.indexOf(a.value) - EXPERIENCE_TYPES.indexOf(b.value),
	},

	minMonths: {
		label: "经历时长",
		match: "atLeast",
		measure: (f) => f.months,
		id: (v) => String(v),
		option: (v) => duration(v),
		parse: (raw) => {
			const months = Number(raw);
			return Number.isInteger(months) && months > 0 ? months : undefined;
		},
		compare: (a, b) => a.value - b.value,
	},

	companyTag: plain("外部公司", (f) => f.companyTag),

	industry: {
		label: "外部行业",
		match: "set",
		// 仅按主营行业分面，避免大厂多涉足行业导致分面重叠失真
		values: (f) => f.mainIndustries,
		id: (v) => v,
		option: (v) => v,
		parse: textList,
		compare: byCountThenValue,
	},

	skill: {
		label: "外部技能",
		match: "set",
		values: (f) => f.skills,
		id: (v) => v,
		option: (v) => v,
		parse: textList,
		compare: byCountThenValue,
	},

	recruitment: plain("招聘渠道", (f) => f.recruitment),

	education: {
		...plain("学历", (f) => f.education),
		rank: (f) => f.educationRank,
		compare: byRank,
	},

	schoolTier: plain("学校档", (f) => f.schoolTier),

	overseas: plain("海外学历", (f) => f.overseas),
};

const ORDINAL_KEYS = [
	"level",
	"education",
] as const satisfies readonly DimKey[];

export type OrdinalKey = (typeof ORDINAL_KEYS)[number];

export function isOrdinal(key: string): key is OrdinalKey {
	return (ORDINAL_KEYS as readonly string[]).includes(key);
}

export function orAbove(key: OrdinalKey, value: string): string {
	return `${dimOption(key, value)}及以上`;
}

export const DIM_KEYS = Object.keys(DIMENSIONS) as DimKey[];

export function activeDimKeys(modules: ModuleSet): DimKey[] {
	return DIM_KEYS.filter((key) =>
		moduleActive(DIMENSIONS[key].module, modules),
	);
}

export const VOCAB_KEYS = [
	"companyTag",
	"level",
	"recruitment",
	"education",
	"schoolTier",
	"overseas",
] as const satisfies readonly DimKey[];

export type VocabKey = (typeof VOCAB_KEYS)[number];

export function dimValues<K extends DimKey>(
	key: K,
	fact: DimSource,
): DimUnit[K][] {
	const dim = DIMENSIONS[key];
	if (dim.match === "set") return dim.values(fact);
	const measured = dim.measure(fact);
	return (
		measured === null
			? []
			: MIN_MONTHS_BUCKETS.filter((bucket) => measured >= bucket)
	) as DimUnit[K][];
}

export function dimRank(key: DimKey, fact: DimSource): number | undefined {
	const dim = DIMENSIONS[key];
	if (dim.match !== "set" || !dim.rank) return undefined;
	return dim.rank(fact) ?? undefined;
}

export function dimMatches<K extends DimKey>(
	key: K,
	picked: Picked[K],
	fact: DimSource,
): boolean {
	if (picked === undefined) return true;
	const dim = DIMENSIONS[key];
	if (dim.match === "atLeast") {
		const measured = dim.measure(fact);
		return measured !== null && measured >= (picked as number);
	}
	const ids = new Set(dimPicked<K>(picked).map((v) => dim.id(v)));
	return dim.values(fact).some((v) => ids.has(dim.id(v)));
}

export function dimPicked<K extends DimKey>(picked: Picked[K]): DimUnit[K][] {
	if (picked === undefined) return [];
	return (Array.isArray(picked) ? picked : [picked]) as DimUnit[K][];
}

export function dimId<K extends DimKey>(key: K, value: DimUnit[K]): string {
	return DIMENSIONS[key].id(value);
}

export function dimCompare<K extends DimKey>(
	key: K,
	a: Facet<K>,
	b: Facet<K>,
): number {
	return DIMENSIONS[key].compare(a, b);
}

export function dimOption<K extends DimKey>(key: K, value: DimUnit[K]): string {
	return DIMENSIONS[key].option(value);
}

export function dimText<K extends DimKey>(key: K, value: DimUnit[K]): string {
	const dim = DIMENSIONS[key];
	return dim.text?.(value) ?? `${dim.label} · ${dim.option(value)}`;
}

export function parsePicked(
	raw: Record<string, unknown>,
	modules: ModuleSet,
): Picked {
	const out: Record<string, unknown> = {};
	for (const key of activeDimKeys(modules)) {
		const value = DIMENSIONS[key].parse(raw[key]);
		if (value !== undefined) out[key] = value;
	}
	return out as Picked;
}
