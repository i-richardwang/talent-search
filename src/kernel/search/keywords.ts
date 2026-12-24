import { FILTER_LIST_MAX } from "../dimensions";
import { MAX_TERM_LEN } from "../term";
import { boundedText, TEXT_MAX } from "../text";
import { INDUSTRY_LABEL } from "./condition-label";
import {
	experienceCondition,
	MIN_TERM_LEN,
	personCondition,
	termOf,
} from "./fields";
import type { QueryCondition } from "./query";
import type { Suggestion } from "./result";

export type Keywords = {
	what: string[];
	company: string[];
	industry: string[];
	department: string[];
	school: string[];
	minMonths: number | null;
};

export const NO_KEYWORDS: Keywords = {
	what: [],
	company: [],
	industry: [],
	department: [],
	school: [],
	minMonths: null,
};

/** 顺序对应界面输入框顺序。 */
export const KEYWORD_FIELDS = [
	"what",
	"company",
	"industry",
	"department",
	"school",
] as const;
export type KeywordField = (typeof KEYWORD_FIELDS)[number];

/** 名称存成按包含匹配的判断：前后各加一个 %，特殊字符还要转义，最长也不能超过取值上限。 */
const NAME_RULE = {
	min: 1,
	max: Math.floor((TEXT_MAX - 2) / 2),
	parse: boundedText,
};
export const KEYWORD_RULES = {
	what: { min: MIN_TERM_LEN, max: MAX_TERM_LEN, parse: termOf },
	company: NAME_RULE,
	industry: NAME_RULE,
	department: NAME_RULE,
	school: NAME_RULE,
};

/** 拒绝超长输入，避免截断后改变原始词面。 */
export function parseKeyword(field: KeywordField, input: string) {
	const rule = KEYWORD_RULES[field];
	return input.trim().length <= rule.max ? rule.parse(input) : undefined;
}

/** room：这次搜索还能再加几条条件。经历词一词一条，公司、行业、部门、学校各合成一条。 */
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

export type Added = { values: string[] } | { problem: string };

/** 原样加一个词，不拆：点选的建议和逐个给出的参数里，名称本身可能带逗号。没有新词时交回的就是原来那一组。 */
export function addKeyword(
	k: Keywords,
	field: KeywordField,
	input: string,
	room: number,
): Added {
	const values = k[field];
	if (!input.trim()) return { values };
	const value = parseKeyword(field, input);
	if (!value) return { problem: unfit(field, input.trim()) };
	if (values.includes(value)) return { values };
	const limit = keywordLimit(k, field, room);
	return values.length < limit
		? { values: [...values, value] }
		: { problem: fullText(limit) };
}

function unfit(field: KeywordField, word: string): string {
	const { min, max } = KEYWORD_RULES[field];
	return word.length < min
		? `「${word}」太短，至少 ${min} 个字。`
		: `「${word.slice(0, 8)}…」太长，最多 ${max} 个字。`;
}

export const fullText = (limit: number) =>
	limit > 0
		? `最多 ${limit} 个，请先移除一个。`
		: "搜索条件已满，请先移除一条。";

const SEPARATOR = /[、，,\r\n]+/;

export const separated = (text: string) => SEPARATOR.test(text);

/** 一次写下或粘进来的几个词；空格不拆，英文词组照原样。 */
export function splitKeywords(text: string): string[] {
	const words = text.split(SEPARATOR).map((word) => word.trim());
	return [...new Set(words.filter(Boolean))];
}

/** 一个框里写着、还没收进条件的字；offered 是照着这几个字给出的建议，还没答上来就没有。 */
export type Draft = { text: string; offered?: readonly Suggestion[] };

/** 行业要整个名字对得上才有人，手写的一律不收，只能从建议里选；写着的字只用来筛建议。 */
const pickedOnly = (field: KeywordField) => field === "industry";

/**
 * 回车或粘贴：写下的几个词一起加，有一个不合规或放不下就一个都不加，并说明是哪里不行。
 * 只能选的那一类，写全了又正好在建议里，等同于点了那一条。
 */
export function addDraft(
	k: Keywords,
	field: KeywordField,
	{ text, offered }: Draft,
	room: number,
): Added {
	const name = text.trim().toLowerCase();
	const named =
		pickedOnly(field) &&
		offered?.find((s) => s.field === field && s.value.toLowerCase() === name);
	if (named) return addKeyword(k, field, named.value, room);
	const words = splitKeywords(text);
	const together = words.length > 1 ? "这几个词都没有加上。" : "";
	const values = [...k[field]];
	for (const word of words) {
		const value = parseKeyword(field, word);
		if (!value) return { problem: unfit(field, word) + together };
		if (!values.includes(value)) values.push(value);
	}
	const added = values.length - k[field].length;
	if (added === 0) return { values: k[field] };
	const limit = keywordLimit(k, field, room);
	const free = limit - k[field].length;
	if (pickedOnly(field) && free > 0)
		return { problem: "行业要从建议里逐个选。" };
	if (values.length <= limit) return { values };
	return {
		problem:
			free > 0
				? `还能再加 ${free} 个，这里有 ${added} 个，${together}`
				: fullText(limit),
	};
}

/**
 * 离开写着字的框：收起浮层是离开那一个，提交搜索是离开全部，和回车守同一套规矩。
 * 收不下就是 null，要先改好；只能选的那一类没对上的字只是在筛建议，不算写过，也不拦人。
 */
export function applyDrafts(
	keywords: Keywords,
	drafts: Partial<Record<KeywordField, Draft>>,
	room: number,
): Keywords | null {
	let next = keywords;
	for (const field of KEYWORD_FIELDS) {
		const draft = drafts[field];
		if (!draft) continue;
		const added = addDraft(next, field, draft, room);
		if ("values" in added) next = { ...next, [field]: added.values };
		else if (!pickedOnly(field)) return null;
	}
	return next;
}

export const KEYWORD_LABEL: Record<KeywordField, string> = {
	what: "经历或技能",
	company: "公司",
	industry: INDUSTRY_LABEL,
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
		experienceCondition({ industry: k.industry }),
		experienceCondition({ department: k.department }),
		personCondition({ field: "school", values: k.school }),
	].filter((c) => c !== null);
}
