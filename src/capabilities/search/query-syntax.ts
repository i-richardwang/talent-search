/** 命令行与测试夹具用的单行简写语法（非持久化格式），如 `大模型/推荐系统 kind:external,-实习,+level:>=P7`。 */
import {
	type ExperienceFields,
	experienceCondition,
	PERSON_FIELDS,
	type PersonField,
	personCondition,
} from "#/kernel/search/fields";
import {
	CONDITION_MAX,
	type Mode,
	type QueryCondition,
} from "#/kernel/search/query";

const MODE_SIGN: Record<string, Mode> = {
	"+": "boost",
	"-": "exclude",
};
const OFF_SIGN = "~";
const KEY_SPLIT = ":";
const CONDITION_SPLIT = ",";
const PART_SPLIT = /\s+/;
const VALUE_SPLIT = "/";
const AT_LEAST = ">=";

const EXPERIENCE_KEYS = [
	"company",
	"department",
	"companyTag",
	"kind",
	"minMonths",
] as const;

function conditionOf(group: string): QueryCondition | null {
	let g = group.trim();
	const off = g.startsWith(OFF_SIGN);
	if (off) g = g.slice(1).trim();
	const mode = MODE_SIGN[g[0] ?? ""] ?? "must";
	if (mode !== "must") g = g.slice(1).trim();
	const shared = { mode, ...(off && { off: "user" as const }) };

	const fields: Record<string, unknown> = {};
	const words: string[] = [];
	let person: { field: PersonField; raw: string } | null = null;
	for (const part of g.split(PART_SPLIT).filter(Boolean)) {
		const colon = part.indexOf(KEY_SPLIT);
		const key = colon > 0 ? part.slice(0, colon) : "";
		const raw = part.slice(colon + 1);
		const field = PERSON_FIELDS.find((f) => f === key);
		if (field) person = { field, raw };
		else if (key === "kind" || key === "minMonths")
			fields[key] = raw.split(VALUE_SPLIT)[0];
		else if ((EXPERIENCE_KEYS as readonly string[]).includes(key))
			fields[key] = raw.split(VALUE_SPLIT);
		else words.push(part);
	}
	if (person) {
		const { field, raw } = person;
		return personCondition({
			...shared,
			field,
			...(raw.startsWith(AT_LEAST)
				? { atLeast: raw.slice(AT_LEAST.length) }
				: { values: raw.split(VALUE_SPLIT) }),
		});
	}
	return experienceCondition({
		...(fields as ExperienceFields),
		...shared,
		...(words.length > 0 && { what: words.join(" ").split(VALUE_SPLIT) }),
	});
}

export function parseQuery(text: string): QueryCondition[] {
	const seen = new Map<string, QueryCondition>();
	for (const group of text.split(CONDITION_SPLIT)) {
		const c = conditionOf(group);
		if (c && !seen.has(c.id)) seen.set(c.id, c);
	}
	return [...seen.values()].slice(0, CONDITION_MAX);
}
