/** 按栏位填的条件（关键词栏、命令行、旧记录）直接拼成判断树，不经过 SQL。 */
import {
	DIMENSIONS,
	type DimUnit,
	dimId,
	dimOption,
	dimText,
	isOrdinal,
	type OrdinalKey,
	orAbove,
	textList,
	type VOCAB_KEYS,
} from "../dimensions";
import { dots, duration } from "../format";
import { escapeLike } from "../sql";
import { MAX_TERM_LEN } from "../term";
import { boundedText, escapeRegExp } from "../text";
import { INDUSTRY_LABEL, NAME_LABEL } from "./condition-label";
import { ORDINAL_RANK_COLUMN, ORDINAL_STREAM } from "./ordinal";
import { allOf, anyOf, type Predicate } from "./predicate";
import {
	allowedModes,
	type DraftCondition,
	identified,
	type Mode,
	type QueryCondition,
} from "./query";

const PERSON_COLUMN = {
	level: "level_band",
	education: "education",
	recruitment: "recruitment",
	schoolTier: "school_tier",
	overseas: "overseas",
	school: "school",
} as const;
export type PersonField = keyof typeof PERSON_COLUMN;
export const PERSON_FIELDS = Object.keys(PERSON_COLUMN) as PersonField[];

export type ExperienceFields = {
	mode?: Mode;
	what?: readonly string[];
	company?: readonly string[];
	department?: readonly string[];
	companyTag?: readonly string[];
	/** 公司的主营行业，写法与人才库里的行业名一致；选上级行业就包含它下面的细分。 */
	industry?: readonly string[];
	kind?: DimUnit["kind"];
	minMonths?: number;
	off?: "user";
};

export type PersonFields = {
	mode?: Mode;
	field: PersonField;
	values?: readonly string[];
	/** 只用于有高低的栏位，与 values 二选一。 */
	atLeast?: string;
	off?: "user";
};

/** 单字字面匹配召回噪声过高，经历词至少 2 个字符。 */
export const MIN_TERM_LEN = 2;

/** 单条经历条件的最大经历词数。 */
export const VALUES_MAX = 6;

export function termOf(value: unknown): string | undefined {
	const text = boundedText(value);
	if (!text || text.length < MIN_TERM_LEN || text.length > MAX_TERM_LEN)
		return undefined;
	return text;
}

function termsOf(raw: unknown): string[] {
	const terms = (Array.isArray(raw) ? raw : []).flatMap(
		(item) => termOf(item) ?? [],
	);
	return [...new Set(terms)].slice(0, VALUES_MAX);
}

function listed(
	key: (typeof VOCAB_KEYS)[number],
	raw: readonly unknown[] | undefined,
): string[] {
	return (DIMENSIONS[key].parse(raw) ?? []).map((v) => dimId(key, v));
}

/** 首尾为英文或数字时加边界断言，避免 "Java" 匹配 "JavaScript" 或 "BI" 匹配 "mobile"。 */
function literalPattern(word: string): string {
	const escaped = escapeRegExp(word);
	const lead = /^[a-z0-9]/i.test(word) ? "(?<![a-z0-9])" : "";
	const tail = /[a-z0-9]$/i.test(word) ? "(?![a-z0-9])" : "";
	return `${lead}${escaped}${tail}`;
}

function namedLike(
	columns: readonly string[],
	names: readonly string[],
): Predicate {
	return anyOf(
		names.flatMap((name) =>
			columns.map((col) => ({
				kind: "like" as const,
				col,
				pattern: `%${escapeLike(name)}%`,
				caseInsensitive: true as const,
			})),
		),
	);
}

const NAMED_MAX = 3;

/** 几个取值里符合一个就行，名字照实全说；太多时说前几个和总数。 */
function anyName(names: readonly string[]): string | null {
	if (names.length === 0) return null;
	const shown = names.slice(0, NAMED_MAX).join(" 或 ");
	return names.length > NAMED_MAX ? `${shown} 等 ${names.length} 个` : shown;
}

function built(draft: DraftCondition, off: "user" | undefined): QueryCondition {
	return identified({
		...draft,
		label: boundedText(draft.label) ?? draft.label,
		...(off && { off }),
	});
}

/** 什么都没填，或同时要公司内与外部时，不成条件。 */
export function experienceCondition(
	fields: ExperienceFields,
): QueryCondition | null {
	const mode = fields.mode ?? "must";
	const what = termsOf(fields.what);
	const company = textList(fields.company) ?? [];
	const department = textList(fields.department) ?? [];
	const companyTag = listed("companyTag", fields.companyTag);
	const industry = textList(fields.industry) ?? [];
	const kind = DIMENSIONS.kind.parse(fields.kind);
	const minMonths = DIMENSIONS.minMonths.parse(fields.minMonths);
	const external =
		company.length > 0 ||
		companyTag.length > 0 ||
		industry.length > 0 ||
		kind === "external";
	const internal = department.length > 0 || kind === "internal";
	if (external && internal) return null;
	const items: Predicate[] = [];
	if (kind) items.push({ kind: "compare", col: "kind", op: "=", value: kind });
	if (company.length) items.push(namedLike(["company"], company));
	if (department.length)
		items.push(namedLike(["department", "department_path"], department));
	if (companyTag.length)
		items.push({ kind: "in", col: "company_tag", values: companyTag });
	if (industry.length)
		items.push({
			kind: "array",
			col: "main_industries",
			op: "overlap",
			values: industry,
		});
	// 排除不跨段累计，按单段时长算
	const cumulative = allowedModes({ from: "experience", minMonths }).includes(
		mode,
	);
	if (minMonths && !cumulative)
		items.push({ kind: "compare", col: "months", op: ">=", value: minMonths });
	if (items.length === 0 && what.length === 0 && !minMonths) return null;
	return built(
		{
			label: dots(
				kind ? dimOption("kind", kind) : null,
				anyName(companyTag),
				industry.length ? dots(INDUSTRY_LABEL, anyName(industry)) : null,
				anyName(company),
				anyName(department),
				anyName(what),
				minMonths ? `${duration(minMonths)}以上` : null,
			),
			mode,
			from: "experience",
			...(what.length > 0 && { seek: { patterns: what.map(literalPattern) } }),
			predicate: allOf(items),
			...(minMonths && cumulative && { minMonths }),
		},
		fields.off,
	);
}

export function personCondition({
	mode = "must",
	field,
	values,
	atLeast,
	off,
}: PersonFields): QueryCondition | null {
	if (
		!allowedModes({ from: "person" }).includes(mode) ||
		!PERSON_FIELDS.includes(field)
	)
		return null;
	if (atLeast !== undefined && isOrdinal(field)) {
		const [band] = listed(field, [atLeast]);
		return band
			? built(
					{
						label: dimText(field, orAbove(field, band)),
						mode,
						from: "person",
						predicate: bandAtLeast(field, band),
					},
					off,
				)
			: null;
	}
	const picked =
		field === "school" ? (textList(values) ?? []) : listed(field, values);
	const name = anyName(picked);
	if (!name) return null;
	return built(
		{
			label:
				field === "school"
					? dots(NAME_LABEL.school, name)
					: dimText(field, name),
			mode,
			from: "person",
			predicate:
				field === "school"
					? namedLike(["school"], picked)
					: allOf([{ kind: "in", col: PERSON_COLUMN[field], values: picked }]),
		},
		off,
	);
}

function bandAtLeast(field: OrdinalKey, value: string): Predicate {
	return {
		kind: "scale",
		col: ORDINAL_RANK_COLUMN[field],
		op: ">=",
		value,
		stream: ORDINAL_STREAM[field],
	};
}
