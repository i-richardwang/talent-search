import { FILTER_LIST_MAX } from "../dimensions";
import { MAX_TERM_LEN } from "../term";
import { boundedText, TEXT_MAX } from "../text";
import {
	experienceCondition,
	MIN_TERM_LEN,
	personCondition,
	termOf,
} from "./fields";
import type { QueryCondition } from "./query";

export type Keywords = {
	what: string[];
	company: string[];
	department: string[];
	school: string[];
	minMonths: number | null;
};

export const NO_KEYWORDS: Keywords = {
	what: [],
	company: [],
	department: [],
	school: [],
	minMonths: null,
};

/** 顺序对应界面输入框顺序。 */
export const KEYWORD_FIELDS = [
	"what",
	"company",
	"department",
	"school",
] as const;
export type KeywordField = (typeof KEYWORD_FIELDS)[number];

const NAME_RULE = { min: 1, max: TEXT_MAX, parse: boundedText };
export const KEYWORD_RULES = {
	what: { min: MIN_TERM_LEN, max: MAX_TERM_LEN, parse: termOf },
	company: NAME_RULE,
	department: NAME_RULE,
	school: NAME_RULE,
};

/** 拒绝超长输入，避免截断后改变原始词面。 */
export function parseKeyword(field: KeywordField, input: string) {
	const rule = KEYWORD_RULES[field];
	return input.trim().length <= rule.max ? rule.parse(input) : undefined;
}

/** room：这次搜索还能再加几条条件。经历词一词一条，公司、部门、学校各合成一条。 */
export function keywordLimit(
	k: Keywords,
	field: KeywordField,
	room: number,
): number {
	const names = KEYWORD_FIELDS.filter(
		(key) => key !== "what" && k[key].length > 0,
	).length;
	if (field === "what") return Math.max(room - names, 0);
	return k[field].length || k.what.length + names < room ? FILTER_LIST_MAX : 0;
}

export function addKeyword(
	k: Keywords,
	field: KeywordField,
	input: string,
	room: number,
): string[] | null {
	const values = k[field];
	if (!input.trim()) return values;
	const value = parseKeyword(field, input);
	if (!value) return null;
	if (values.includes(value)) return values;
	return values.length < keywordLimit(k, field, room)
		? [...values, value]
		: null;
}

export function applyKeywordDrafts(
	keywords: Keywords,
	drafts: Partial<Record<KeywordField, string>>,
	room: number,
): Keywords | null {
	let next = keywords;
	for (const field of KEYWORD_FIELDS) {
		const values = addKeyword(next, field, drafts[field] ?? "", room);
		if (values === null) return null;
		next = { ...next, [field]: values };
	}
	return next;
}

export const KEYWORD_LABEL: Record<KeywordField, string> = {
	what: "经历或技能",
	company: "公司",
	department: "部门",
	school: "学校",
};

export function conditionsOfKeywords(k: Keywords): QueryCondition[] {
	return [
		...k.what.map((term) =>
			experienceCondition({
				what: [term],
				...(k.minMonths && { minMonths: k.minMonths }),
			}),
		),
		experienceCondition({ company: k.company }),
		experienceCondition({ department: k.department }),
		personCondition({ field: "school", values: k.school }),
	].filter((c) => c !== null);
}
