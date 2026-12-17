import { FILTER_LIST_MAX } from "#/kernel/dimensions";
import { dots, duration } from "#/kernel/format";
import {
	CONDITION_MAX,
	type Condition,
	conditionsOf,
	type ExperienceCondition,
	MIN_TERM_LEN,
	type PersonCondition,
	termOf,
} from "#/kernel/search/condition";
import { MAX_TERM_LEN } from "#/kernel/term";
import { boundedText, TEXT_MAX } from "#/kernel/text";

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

export function keywordLimit(k: Keywords, field: KeywordField): number {
	const names = KEYWORD_FIELDS.filter(
		(key) => key !== "what" && k[key].length > 0,
	).length;
	if (field === "what") return CONDITION_MAX - names;
	return k[field].length || k.what.length + names < CONDITION_MAX
		? FILTER_LIST_MAX
		: 0;
}

export function addKeyword(
	k: Keywords,
	field: KeywordField,
	input: string,
): string[] | null {
	const values = k[field];
	if (!input.trim()) return values;
	const value = parseKeyword(field, input);
	if (!value) return null;
	if (values.includes(value)) return values;
	return values.length < keywordLimit(k, field) ? [...values, value] : null;
}

export function applyKeywordDrafts(
	keywords: Keywords,
	drafts: Partial<Record<KeywordField, string>>,
): Keywords | null {
	let next = keywords;
	for (const field of KEYWORD_FIELDS) {
		const values = addKeyword(next, field, drafts[field] ?? "");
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

export function conditionsOfKeywords(k: Keywords): Condition[] {
	return conditionsOf([
		...k.what.map((term) => ({
			about: "experience",
			mode: "must",
			what: [term],
			minMonths: k.minMonths ?? undefined,
		})),
		{ about: "experience", mode: "must", company: k.company },
		{ about: "experience", mode: "must", department: k.department },
		{ about: "person", mode: "must", field: "school", values: k.school },
	]);
}

const isWhat = (
	c: Condition,
): c is ExperienceCondition & { what: readonly [string] } =>
	c.about === "experience" &&
	c.mode === "must" &&
	c.what?.length === 1 &&
	!c.company &&
	!c.department &&
	!c.companyTag &&
	!c.kind;

const onlyNames =
	<F extends "company" | "department">(field: F) =>
	(
		c: Condition,
	): c is ExperienceCondition & Required<Pick<ExperienceCondition, F>> =>
		c.about === "experience" &&
		c.mode === "must" &&
		Object.keys(c).sort().join() === ["about", "mode", field].sort().join();

const isSchool = (c: Condition): c is PersonCondition & { field: "school" } =>
	c.about === "person" && c.mode === "must" && c.field === "school";

export function keywordsOf(conditions: readonly Condition[]): Keywords | null {
	if (conditions.some((c) => c.off)) return null;
	const what = conditions.filter(isWhat);
	const company = conditions.filter(onlyNames("company"));
	const department = conditions.filter(onlyNames("department"));
	const school = conditions.filter(isSchool);
	if (
		what.length + company.length + department.length + school.length !==
		conditions.length
	)
		return null;
	if (company.length > 1 || department.length > 1 || school.length > 1)
		return null;
	const months = new Set(what.map((c) => c.minMonths ?? null));
	if (months.size > 1) return null;
	return {
		what: what.map((c) => c.what[0]),
		company: [...(company[0]?.company ?? [])],
		department: [...(department[0]?.department ?? [])],
		school: [...(school[0]?.values ?? [])],
		minMonths: [...months][0] ?? null,
	};
}

export function keywordTitle(k: Keywords): string {
	return dots(
		k.what.join("、") || null,
		k.company.join("、") || null,
		k.department.join("、") || null,
		k.school.join("、") || null,
		k.minMonths && k.what.length > 0
			? `累计 ${duration(k.minMonths)}以上`
			: null,
	);
}
