/** 命令行与测试夹具用的单行简写语法（非持久化格式），如 `大模型/推荐系统 kind:external,-实习,+level:>=P7`。 */

import { DomainError } from "#/kernel/errors";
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

/** 用 `/` 分隔并列取值；值本身含 `/` 时写 `\/`（如 `industry:消费\/零售`）。 */
function splitValues(raw: string): string[] {
	const out: string[] = [];
	let current = "";
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] === "\\" && raw[i + 1] === VALUE_SPLIT) {
			current += VALUE_SPLIT;
			i++;
		} else if (raw[i] === VALUE_SPLIT) {
			out.push(current);
			current = "";
		} else {
			current += raw[i];
		}
	}
	out.push(current);
	return out;
}

const EXPERIENCE_KEYS = [
	"company",
	"department",
	"companyTag",
	"industry",
	"kind",
	"minMonths",
] as const;

function conditionOf(group: string): QueryCondition | null {
	let g = group.trim();
	const off = g.startsWith(OFF_SIGN);
	if (off) g = g.slice(1).trim();
	const mode = MODE_SIGN[g[0] ?? ""] ?? "must";
	if (mode !== "must") g = g.slice(1).trim();
	if (!g) return null;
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
			fields[key] = splitValues(raw)[0];
		else if ((EXPERIENCE_KEYS as readonly string[]).includes(key))
			fields[key] = splitValues(raw);
		else words.push(part);
	}
	const { field, raw } = person ?? {};
	const condition =
		field && raw !== undefined
			? personCondition({
					...shared,
					field,
					...(raw.startsWith(AT_LEAST)
						? { atLeast: raw.slice(AT_LEAST.length) }
						: { values: splitValues(raw) }),
				})
			: experienceCondition({
					...(fields as ExperienceFields),
					...shared,
					...(words.length > 0 && { what: splitValues(words.join(" ")) }),
				});
	if (!condition) throw new DomainError(`「${group.trim()}」不成一条条件`);
	return condition;
}

/** 空的组跳过；写了字却不成条件的、条数太多的报错，不悄悄去掉。 */
export function parseQuery(text: string): QueryCondition[] {
	const seen = new Map<string, QueryCondition>();
	for (const group of text.split(CONDITION_SPLIT)) {
		const c = conditionOf(group);
		if (c && !seen.has(c.id)) seen.set(c.id, c);
	}
	if (seen.size > CONDITION_MAX)
		throw new DomainError(`一次搜索最多 ${CONDITION_MAX} 条条件`);
	return [...seen.values()];
}
