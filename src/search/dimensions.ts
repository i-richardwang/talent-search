/**
 * 筛选维度的唯一声明：取值、身份、解析、匹配方式、排序和文案。
 * 条件与 URL/RPC 共用 parse；分面与内存筛选共用 values。
 * 筛选在 rank.ts 的内存事实上按 match 家族求值（`dimValues`）；自由文本公司名、学校名属于
 * SearchFilters。
 */
import {
	EXPERIENCE_TYPE_NAMES,
	EXPERIENCE_TYPES,
	type ExperienceType,
	isExperienceType,
} from "#/lib/experience";
import { duration } from "#/lib/format";
import { STATUS_FIELD } from "#/lib/person-status";
import { boundedText } from "./text";
import { MIN_MONTHS_BUCKETS } from "./weights";

/**
 * 序列取值是完整的一级、二级组合；二级名称可能跨一级重名。
 */
type SeqPick = { l1: string; l2: string };

/** 每一维**一个取值**的类型。选中的那些是它的集合还是单个取值，由 `Picked` 说。 */
export type DimUnit = {
	talentType: string;
	touchIntent: string;
	touchRecency: string;
	pool: string;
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

/**
 * 集合维：一维之内可以选多项，它们之间是「或」。
 *
 * 其余两维不是集合，只装一个取值：「在职」和「外部」两个都要就是不筛，
 * 「至少 6 个月」或「至少 1 年」两个都要说不清是哪个。
 */
const MULTI_KEYS = [
	"pool",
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

/** 这一维能不能多选。写回 URL 的形状看它，所以运行时也要知道这件事。 */
export function isMulti(key: DimKey): boolean {
	return (MULTI_KEYS as readonly string[]).includes(key);
}

/** 一次选择：URL 上的筛选。每一维选了什么，集合维一列、单值维一个。 */
export type Picked = {
	[K in DimKey]?: K extends MultiKey ? DimUnit[K][] : DimUnit[K];
};

/** 分面读取的人员与经历属性；没有有效经历时，单值经历属性为空。 */
export type DimSource = {
	talentType?: string;
	touchIntent?: string | null;
	touchRecency?: string | null;
	pools?: string[];
	months: number | null;
	/** 登记的序列，外部的段是模型对齐的序列（目录视图的 `seq_l1`、`seq_l2`） */
	seqL1: string | null;
	seqL2: string | null;
	companyTag: string | null;
	/**
	 * 外部那家公司的主营行业，连同每一级上级（目录视图的 `main_industries`）：点上级行业
	 * 能看到它下面每个细分的人。没认出公司、公司没有行业时是空数组
	 */
	mainIndustries: string[];
	/**
	 * 这一段抽出来的能力词，连同每个词往上的每一层更宽的词（目录视图的 `skills`）：
	 * 写了「销售数据分析」的段在这里也有「数据分析」，点宽的词能看到细的人。每个词取的是
	 * 词表里的标准写法，别名不成为一项。没有就是空数组
	 */
	skills: string[];
	kind: "internal" | "external" | null;
	experienceType: ExperienceType | null;
	/** 当前职级归入的档（`employment.cur_level_band`），不是职级原文 */
	level: string;
	levelRank: number | null;
	recruitment: string;
	education: string;
	educationRank: number | null;
	/** 最高学历那所学校的档（`person_card.school_tier`），档与档之间不比高低 */
	schoolTier: string;
	/** 最高学历是不是海外取得，目录视图写成「是」「否」；没有记录时为空 */
	overseas: string | null;
};

/**
 * 分面里的一行：一个候选取值和它下面的人数。有高低的维（`ORDINAL_KEYS`）带上
 * 档高，筛选栏按它从低到高排。
 */
export type Facet<K extends DimKey = DimKey> = {
	value: DimUnit[K];
	n: number;
	rank?: number;
};

/**
 * 怎么算命中。只有两个家族，各写一次求值器：
 *
 * - `set`：取值是选中的那几个之一。
 * - `atLeast`：一条阈值。候选档位由 `MIN_MONTHS_BUCKETS` 给出（一段 36 个月的
 *   经历同时算进 6/12/24/36 四档），但判定用的是原值——手拼的 `minMonths=7`
 *   仍然按 7 个月生效，而不是因为它不在档位上就静默筛空。
 */
type Match<K extends DimKey> =
	| {
			match: "set";
			values: (fact: DimSource) => DimUnit[K][];
			/** 有高低的维：这段事实上那个取值的档高 */
			rank?: (fact: DimSource) => number | null;
	  }
	| { match: "atLeast"; measure: (fact: DimSource) => number | null };

type Dimension<K extends DimKey> = Match<K> & {
	/** 维度名。筛选栏的分区标题、条件 chip 上的前缀都读它。 */
	label: string;
	/** 分组与比较用的内部身份。不出现在 URL 上。 */
	id: (value: DimUnit[K]) => string;
	/** 一个取值在筛选栏里怎么写。分区标题已经说了是什么的，这里不必重复。 */
	option: (value: DimUnit[K]) => string;
	/** 这个取值单独拎出来怎么显示（人的条件在 chip 上的标签）。默认是「维度名 · 取值」。 */
	text?: (value: DimUnit[K]) => string;
	/** 不可信输入 → 这一维的取值。URL 与 RPC 共用。 */
	parse: (raw: unknown) => Picked[K];
	/** 候选怎么排。 */
	compare: (a: Facet<K>, b: Facet<K>) => number;
};

/**
 * 一维最多能同时选中几项。分面里最长的那一维（序列）也就几十项，全勾上都到不了
 * 这个数——超过它的只可能是手拼的 URL，而每多一项，取数之后的每一条事实都要多比
 * 一次。
 */
export const FILTER_LIST_MAX = 64;

/**
 * 一列不可信的文本。空列表归为 `undefined`——「一项都没选」和「这一维不筛」是同
 * 一件事，留一个空数组在 URL 上只会让筛选栏的组名数出一项没有行可以点掉的筛选。
 * 哪些串不算这一维的取值由维度自己说（`plain` 的 `isValue`）。
 * 公司名与学校名（`params.ts`）走同一条：它们不在这张表里，但「一列名字」和
 * 「一列取值」是同一种东西，上限也是同一个。
 */
export function textList(input: unknown): string[] | undefined {
	if (!Array.isArray(input)) return undefined;
	const out = [
		...new Set(
			input.map(boundedText).filter((v): v is string => v !== undefined),
		),
	].slice(0, FILTER_LIST_MAX);
	return out.length > 0 ? out : undefined;
}

/** 合成 id 的分隔符：序列名里出现「/」并不稀奇，得用数据里不可能出现的字符。 */
const SEP = "\u0001";

/**
 * 未知不属于维度取值。分面、输入解析与模型词表共用这一排除范围。
 */
export const NOT_A_VALUE = ["未知"] as const;

/** 海外学历这一维的取值：登记的是布尔，筛选和条件里写「是」「否」。 */
export function overseasValue(abroad: boolean | null): string | null {
	return abroad === null ? null : abroad ? "是" : "否";
}

/** 有高低的维按档从低到高排；档高相同（不该发生）时按名字。 */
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

/**
 * 取值即标签的集合维共用这一份声明：从事实的哪一列读、哪些串不算取值，都只说一次。
 */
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
			// 筛掉不算取值的之后可能一个不剩：那和「这一维不筛」是同一件事，
			// 留一个空数组会让「有没有筛选」的判断出错。
			const values = textList(raw)?.filter(isValue);
			return values && values.length > 0 ? values : undefined;
		},
		compare: byCountThenValue,
	};
}

/** 经历来源的两种取值叫什么：筛选的选项和搜索条件的详情（`search/catalog.ts`）同一套。 */
export const KIND_NAMES = {
	internal: "公司内经历",
	external: "外部经历",
} as const;

/**
 * 这张表是维度在全站的唯一定义。
 *
 * 顺序就是筛选栏里从上到下的顺序。
 */
export const DIMENSIONS: { [K in DimKey]: Dimension<K> } = {
	talentType: plain(STATUS_FIELD.talentType, (f) => f.talentType ?? null),
	touchIntent: plain(STATUS_FIELD.intent, (f) => f.touchIntent ?? null),
	touchRecency: plain(STATUS_FIELD.lastTouched, (f) => f.touchRecency ?? null),
	pool: { ...plain("人才池", () => null), values: (f) => f.pools ?? [] },
	seq: {
		label: "序列",
		match: "set",
		// 两级都要有值：只有一级的话身份会编码成「技术」加一个空的二级，
		// 而那不是任何一个选项点得出来的东西。
		values: (f) => (f.seqL1 && f.seqL2 ? [{ l1: f.seqL1, l2: f.seqL2 }] : []),
		id: (v) => v.l1 + SEP + v.l2,
		// 二级序列名跨一级会重名，一级省不掉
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
		// 校验最严的一维：它是唯一参与数值比较的筛选，负数会让它恒真
		// （`months >= -999`），小数会渲染出「1 年 0.5 个月」这种档位——
		// 两者都不报错，只会安静地给出说不通的结果。
		parse: (raw) => {
			const months = Number(raw);
			return Number.isInteger(months) && months > 0 ? months : undefined;
		},
		// 档位按档位排：它是有序的量，不是并列的类别
		compare: (a, b) => a.value - b.value,
	},

	companyTag: plain("外部公司", (f) => f.companyTag),

	industry: {
		label: "外部行业",
		match: "set",
		// 按主营算：涉足的业务一家大公司能有十来个，都算进来每个行业下都是同一批人
		values: (f) => f.mainIndustries,
		id: (v) => v,
		option: (v) => v,
		parse: textList,
		compare: byCountThenValue,
	},

	skill: {
		label: "外部技能",
		match: "set",
		// 技能来自外部自述，只说明写过；没有技能边的段不满足此筛选。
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

/**
 * 有高低的维：职级档和学历。取值是档名，档高来自语料（`person_card` 上的档高列），
 * 条件可以说「某档及以上」（`condition.ts` 的 `atLeast`）。
 */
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

/** 全部维度，按声明顺序。加一维只要在上面加一段，其余各处自动跟着变。 */
export const DIM_KEYS = Object.keys(DIMENSIONS) as DimKey[];

/**
 * 有语料词表的那几维：查询理解时模型只能从库里真实存在的取值里挑。其余三维挑
 * 不了——序列要先知道全套序列树，经历来源是二选一，经历时长是连续量。
 *
 * 取值从哪张表数出来是 SQL 那一半的事（`search.ts` 的 `VOCAB_COLUMN`），那份表
 * 按这里穷尽；词表的形状（`intent.ts` 的 `Vocabulary`）也从这里来。
 */
export const VOCAB_KEYS = [
	"companyTag",
	"level",
	"recruitment",
	"education",
	"schoolTier",
	"overseas",
] as const satisfies readonly DimKey[];

export type VocabKey = (typeof VOCAB_KEYS)[number];

/** 一段经历在这一维上的候选取值。空值不出现：它说的是「没记录」，不是取值。 */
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

/** 这段事实上这一维取值的档高。没有高低的维、或这一项没有档，都是 `undefined`。 */
export function dimRank(key: DimKey, fact: DimSource): number | undefined {
	const dim = DIMENSIONS[key];
	if (dim.match !== "set" || !dim.rank) return undefined;
	return dim.rank(fact) ?? undefined;
}

/** 这一段经历过不过这一维的筛选。 */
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

/** 这一维选中的那些取值，摊平成一列——集合维给多个，单值维给一个。 */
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

/** 不可信输入 → 一次完整的选择。URL 与 RPC 的维度校验共用此入口。 */
export function parsePicked(raw: Record<string, unknown>): Picked {
	const out: Record<string, unknown> = {};
	for (const key of DIM_KEYS) {
		const value = DIMENSIONS[key].parse(raw[key]);
		if (value !== undefined) out[key] = value;
	}
	return out as Picked;
}
