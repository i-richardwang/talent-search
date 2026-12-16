import {
	DIMENSIONS,
	type DimUnit,
	dimId,
	isOrdinal,
	type OrdinalKey,
	textList,
	type VOCAB_KEYS,
} from "#/kernel/dimensions";
import { MAX_TERM_LEN } from "#/kernel/term";
import { boundedText } from "#/kernel/text";

export const MODES = ["must", "boost", "exclude"] as const;
export type Mode = (typeof MODES)[number];
export const PERSON_MODES = ["must", "boost"] as const;
export type PersonMode = (typeof PERSON_MODES)[number];

export const PERSON_FIELDS = [
	"level",
	"education",
	"recruitment",
	"schoolTier",
	"overseas",
	"school",
] as const;
type PersonField = (typeof PERSON_FIELDS)[number];
export type PersonDim = Exclude<PersonField, "school">;

type Kind = DimUnit["kind"];

type Off = "user";

type Some<T> = readonly [T, ...T[]];

export type ExperienceCondition = {
	about: "experience";
	mode: Mode;
	what?: Some<string>;
	company?: Some<string>;
	department?: Some<string>;
	companyTag?: Some<string>;
	kind?: Kind;
	minMonths?: number;
	off?: Off;
};

export type PersonCondition = {
	about: "person";
	mode: PersonMode;
	off?: Off;
} & (
	| {
			field: PersonField;
			values: Some<string>;
	  }
	| {
			field: OrdinalKey;
			atLeast: string;
	  }
);

export type Condition = ExperienceCondition | PersonCondition;

function isPersonDim(field: PersonField): field is PersonDim {
	return field !== "school";
}

/** 单字字面匹配召回噪声过高，经历词至少 2 个字符。 */
export const MIN_TERM_LEN = 2;

export function termOf(value: unknown): string | undefined {
	const text = boundedText(value);
	if (!text || text.length < MIN_TERM_LEN || text.length > MAX_TERM_LEN)
		return undefined;
	return text;
}

export const CONDITION_MAX = 12;

/** 单条经历条件的最大经历词数；词表维度使用 FILTER_LIST_MAX，避免截断多序列职级档。 */
export const VALUES_MAX = 6;

function whatOf(raw: unknown): string[] {
	const out: string[] = [];
	for (const item of Array.isArray(raw) ? raw : []) {
		const text = termOf(item);
		if (text && !out.includes(text)) out.push(text);
		if (out.length === VALUES_MAX) break;
	}
	return out;
}

function dimList<K extends (typeof VOCAB_KEYS)[number]>(
	key: K,
	raw: unknown,
): string[] {
	const picked = DIMENSIONS[key].parse(raw);
	return (picked ?? []).map((v) => dimId(key, v));
}

function some(list: readonly string[] | undefined): Some<string> | undefined {
	return list && list.length > 0
		? (list as unknown as Some<string>)
		: undefined;
}

export function conditionsOf(raw: unknown): Condition[] {
	const list: Condition[] = [];
	const seen = new Set<string>();
	for (const item of Array.isArray(raw) ? raw : []) {
		const entry = (item ?? {}) as Record<string, unknown>;
		const mode = MODES.includes(entry.mode as Mode)
			? (entry.mode as Mode)
			: "must";
		const off = entry.off === "user" ? ("user" as const) : undefined;
		const condition =
			entry.about === "experience"
				? experienceOf(entry, mode)
				: entry.about === "person" && isPersonMode(mode)
					? personOf(entry, mode)
					: null;
		if (!condition) continue;
		const key = conditionKey(condition);
		if (seen.has(key)) continue;
		seen.add(key);
		list.push(off ? { ...condition, off } : condition);
		if (list.length === CONDITION_MAX) break;
	}
	return list;
}

function experienceOf(
	entry: Record<string, unknown>,
	mode: Mode,
): ExperienceCondition | null {
	const what = some(whatOf(entry.what));
	const company = some(textList(entry.company));
	const department = some(textList(entry.department));
	const companyTag = some(dimList("companyTag", entry.companyTag));
	const kind = DIMENSIONS.kind.parse(entry.kind);
	const minMonths = DIMENSIONS.minMonths.parse(entry.minMonths);
	if (!what && !company && !department && !companyTag && !kind && !minMonths)
		return null;
	const external = Boolean(company || companyTag) || kind === "external";
	const internal = Boolean(department) || kind === "internal";
	if (external && internal) return null;
	return {
		about: "experience",
		mode,
		...(what && { what }),
		...(company && { company }),
		...(department && { department }),
		...(companyTag && { companyTag }),
		...(kind && { kind }),
		...(minMonths && { minMonths }),
	};
}

function isPersonMode(mode: Mode): mode is PersonMode {
	return (PERSON_MODES as readonly Mode[]).includes(mode);
}

function personOf(
	entry: Record<string, unknown>,
	mode: PersonMode,
): PersonCondition | null {
	const field = String(entry.field) as PersonField;
	if (!(PERSON_FIELDS as readonly string[]).includes(field)) return null;
	if (isOrdinal(field) && entry.atLeast !== undefined) {
		const [atLeast] = dimList(field, [entry.atLeast]);
		return atLeast ? { about: "person", mode, field, atLeast } : null;
	}
	const values = some(
		isPersonDim(field) ? dimList(field, entry.values) : textList(entry.values),
	);
	return values ? { about: "person", mode, field, values } : null;
}

export function conditionKey(condition: Condition): string {
	const { off: _off, ...rest } = condition;
	return JSON.stringify(sortedEntries(rest));
}

/** 按键名排序，避免数据库 jsonb 读回后键序变化影响哈希一致性。 */
export function sortedEntries(record: object) {
	return Object.entries(record).toSorted(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	);
}
