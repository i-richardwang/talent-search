import {
	type Condition,
	conditionKey,
	type ExperienceCondition,
} from "#/kernel/search/condition";
import { conditionLabel } from "#/kernel/search/condition-label";
import type { Query, QueryCondition } from "#/kernel/search/query";
import type { SearchSpec } from "#/kernel/search/spec";
import { escapeLike } from "#/kernel/sql";
import { rankOf } from "#/platform/db/catalog";
import { ORDINAL_STREAM } from "#/platform/db/schema";

/** 首尾为英文或数字时加边界断言，避免 "Java" 匹配 "JavaScript" 或 "BI" 匹配 "mobile"。 */
function literalPattern(word: string): string {
	const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const lead = /^[a-z0-9]/i.test(word) ? "(?<![a-z0-9])" : "";
	const tail = /[a-z0-9]$/i.test(word) ? "(?![a-z0-9])" : "";
	return `${lead}${escaped}${tail}`;
}

const PERSON_COLUMN = {
	level: "level_band",
	education: "education",
	recruitment: "recruitment",
	schoolTier: "school_tier",
	overseas: "overseas",
} as const;

type Built = { where: string; params: Record<string, string | number> };

class Where {
	private readonly parts: string[] = [];
	readonly params: Record<string, string | number> = {};
	private next = 0;

	param(value: string | number): string {
		const name = `v${this.next++}`;
		this.params[name] = value;
		return `:${name}`;
	}

	add(part: string) {
		this.parts.push(part);
	}

	anyLike(columns: readonly string[], names: readonly string[]) {
		const each = names.flatMap((name) => {
			const pattern = this.param(`%${escapeLike(name)}%`);
			return columns.map((column) => `${column} ilike ${pattern}`);
		});
		this.add(`(${each.join(" or ")})`);
	}

	inList(column: string, values: readonly string[]) {
		this.add(`${column} in (${values.map((v) => this.param(v)).join(", ")})`);
	}

	built(): Built {
		return {
			where: this.parts.length > 0 ? this.parts.join(" and ") : "true",
			params: this.params,
		};
	}
}

function segment(c: ExperienceCondition): Where {
	const w = new Where();
	if (c.kind) w.add(`e.kind = ${w.param(c.kind)}`);
	if (c.company) w.anyLike(["e.company"], c.company);
	if (c.department)
		w.anyLike(["e.department", "e.department_path"], c.department);
	if (c.companyTag) w.inList("e.company_tag", c.companyTag);
	// exclude 条件的 minMonths 按单段时长过滤，不跨段累计
	if (c.mode === "exclude" && c.minMonths)
		w.add(`e.months >= ${w.param(c.minMonths)}`);
	return w;
}

function person(c: Extract<Condition, { about: "person" }>): Where {
	const w = new Where();
	if ("atLeast" in c) {
		const column = PERSON_COLUMN[c.field];
		const rank = rankOf("person", column);
		if (!rank) throw new Error(`目录里 person.${column} 没有档高列`);
		w.add(
			`p.${rank} >= (select s.rank from scale s where s.stream = '${ORDINAL_STREAM[c.field]}' and s.value = ${w.param(c.atLeast)})`,
		);
	} else if (c.field === "school") w.anyLike(["p.school"], c.values);
	else w.inList(`p.${PERSON_COLUMN[c.field]}`, c.values);
	return w;
}

function fnv(text: string, seed: number): string {
	let h = seed;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

function conditionId(c: Condition): string {
	const key = conditionKey(c);
	return `c${fnv(key, 0x811c9dc5)}${fnv(key, 0x01234567)}`;
}

export function compileCondition(c: Condition): QueryCondition {
	const base = {
		id: conditionId(c),
		label: conditionLabel(c),
		mode: c.mode,
		...(c.off && { off: c.off }),
	};
	if (c.about === "person")
		return { ...base, from: "person", ...trimmed(person(c).built()) };
	return {
		...base,
		from: "experience",
		...(c.what && { seek: { patterns: c.what.map(literalPattern) } }),
		...trimmed(segment(c).built()),
		...(c.mode !== "exclude" && c.minMonths && { minMonths: c.minMonths }),
	};
}

function trimmed({ where, params }: Built) {
	return Object.keys(params).length > 0 ? { where, params } : { where };
}

export function compileConditions(conditions: readonly Condition[]): Query {
	return { conditions: conditions.map(compileCondition) };
}

export function queryOfSpec(spec: SearchSpec): Query {
	return "query" in spec ? spec.query : compileConditions(spec.conditions);
}

export function activeConditions(spec: SearchSpec | null) {
	return spec ? queryOfSpec(spec).conditions.filter((c) => !c.off) : [];
}
