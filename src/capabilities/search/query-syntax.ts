/** 命令行与测试夹具用的单行简写语法（非持久化格式），如 `大模型/推荐系统 kind:external,-实习,+level:>=P7`。 */
import {
	type Condition,
	conditionsOf,
	type Mode,
	PERSON_FIELDS,
} from "#/kernel/search/condition";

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

export function parseQuery(text: string): Condition[] {
	const drafts = text.split(CONDITION_SPLIT).map((group) => {
		let g = group.trim();
		const off = g.startsWith(OFF_SIGN);
		if (off) g = g.slice(1).trim();
		const mode = MODE_SIGN[g[0] ?? ""] ?? "must";
		if (mode !== "must") g = g.slice(1).trim();

		const draft: Record<string, unknown> = { about: "experience", mode };
		const words: string[] = [];
		for (const part of g.split(PART_SPLIT).filter(Boolean)) {
			const colon = part.indexOf(KEY_SPLIT);
			const key = colon > 0 ? part.slice(0, colon) : "";
			const raw = part.slice(colon + 1);
			const values = raw.split(VALUE_SPLIT);
			if ((PERSON_FIELDS as readonly string[]).includes(key)) {
				draft.about = "person";
				draft.field = key;
				if (raw.startsWith(AT_LEAST))
					draft.atLeast = raw.slice(AT_LEAST.length);
				else draft.values = values;
			} else if (key === "kind" || key === "minMonths") draft[key] = values[0];
			else if ((EXPERIENCE_KEYS as readonly string[]).includes(key))
				draft[key] = values;
			else words.push(part);
		}
		if (words.length > 0) draft.what = words.join(" ").split(VALUE_SPLIT);
		return { ...draft, ...(off && { off: "user" }) };
	});
	return conditionsOf(drafts);
}
