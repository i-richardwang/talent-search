import { hashOf } from "../hash";
import { boundedText } from "../text";
import { MODE_NAME } from "./condition-label";
import {
	type Predicate,
	predicateKey,
	predicateSchema,
	type Scalar,
} from "./predicate";

export const MODES = ["must", "boost", "exclude"] as const;
export type Mode = (typeof MODES)[number];

export const CONDITION_MAX = 12;

/** 模型写的 where 的长度上限。 */
export const WHERE_MAX = 8_000;

/** patterns 为空时由 predicate 圈定全部候选段；无 criterion 时召回即生效。 */
export type Seek = { patterns: string[]; criterion?: string };

type Head = {
	label: string;
	mode: Mode;
	off?: "user";
	from: "experience" | "person";
	seek?: Seek;
	minMonths?: number;
};

export type QueryCondition = Head & { id: string; predicate: Predicate };

/** 一次搜索的全部条件；关键词、AI、命令行与历史记录都是这一种形状。 */
export type SearchSpec = { conditions: QueryCondition[] };

export type DraftCondition = Head & { id?: string; predicate: Predicate };

/** 模型写条件用的 SQL 形式，只出现在工具调用与提示词里。 */
export type WhereText = { where: string; params?: Record<string, Scalar> };

export type WhereDraft = Head & WhereText & { id?: string };

export type Claim = QueryCondition & {
	from: "experience";
	mode: "must" | "boost";
	seek: Seek;
};

type Gate = QueryCondition & { mode: "must" | "boost" };

export type Exclusion = QueryCondition & {
	from: "experience";
	mode: "exclude";
};

/** 带判据的排除：是否踩中要靠核验，不参与圈定名单，确认后只把人沉到队尾。 */
export type Veto = Exclusion & { seek: Seek & { criterion: string } };

export type Roles = {
	claims: Claim[];
	gates: Gate[];
	prefer: Gate[];
	excludes: Exclusion[];
	vetoes: Veto[];
};

export function seeks(c: QueryCondition): c is QueryCondition & {
	seek: Seek;
} {
	return c.seek !== undefined;
}

export function isClaim(c: QueryCondition): c is Claim {
	return c.from === "experience" && c.mode !== "exclude" && seeks(c);
}

export function activeConditions(spec: SearchSpec | null): QueryCondition[] {
	return spec ? spec.conditions.filter((c) => !c.off) : [];
}

export function rolesOf(spec: SearchSpec): Roles {
	const roles: Roles = {
		claims: [],
		gates: [],
		prefer: [],
		excludes: [],
		vetoes: [],
	};
	for (const c of activeConditions(spec)) {
		if (c.mode === "exclude")
			if (c.seek?.criterion) roles.vetoes.push(c as Veto);
			else roles.excludes.push(c as Exclusion);
		else if (isClaim(c)) roles.claims.push(c);
		else if (c.mode === "must") roles.gates.push(c as Gate);
		else roles.prefer.push(c as Gate);
	}
	return roles;
}

const PATTERNS_MAX = 24;
const PATTERN_MAX = 120;
const CRITERION_MAX = 600;

const MONTHS_MAX = 600;

const ID = /^[\w-]{1,64}$/;

function seekOf(raw: unknown): Seek | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const entry = raw as Record<string, unknown>;
	const patterns: string[] = [];
	for (const item of Array.isArray(entry.patterns) ? entry.patterns : []) {
		if (typeof item !== "string") continue;
		const pattern = item.trim();
		if (!pattern || pattern.length > PATTERN_MAX || patterns.includes(pattern))
			continue;
		patterns.push(pattern);
		if (patterns.length === PATTERNS_MAX) break;
	}
	const criterion =
		typeof entry.criterion === "string" ? entry.criterion.trim() : "";
	if (criterion.length > CRITERION_MAX) return undefined;
	if (patterns.length === 0 && !criterion) return undefined;
	return { patterns, ...(criterion && { criterion }) };
}

function headOf(
	entry: Record<string, unknown>,
): (Head & { id?: string }) | null {
	const label = boundedText(entry.label);
	const mode = MODES.find((m) => m === entry.mode);
	const from =
		entry.from === "experience" || entry.from === "person" ? entry.from : null;
	if (!label || !mode || !from) return null;
	if (from === "person" && mode === "exclude") return null;
	const id =
		typeof entry.id === "string" && ID.test(entry.id) ? entry.id : null;
	const seek = from === "experience" ? seekOf(entry.seek) : undefined;
	if (from === "experience" && entry.seek !== undefined && !seek) return null;
	const months =
		from === "experience" && mode !== "exclude" ? entry.minMonths : undefined;
	const minMonths =
		typeof months === "number" &&
		Number.isInteger(months) &&
		months > 0 &&
		months <= MONTHS_MAX
			? months
			: undefined;
	return {
		...(id && { id }),
		label,
		mode,
		...(entry.off === "user" && { off: "user" as const }),
		from,
		...(seek && { seek }),
		...(minMonths && { minMonths }),
	};
}

function listOf<T extends { id?: string }>(
	raw: unknown,
	read: (entry: Record<string, unknown>) => T | null,
): T[] {
	const out: T[] = [];
	const ids = new Set<string>();
	for (const item of Array.isArray(raw) ? raw : []) {
		const one = read((item ?? {}) as Record<string, unknown>);
		if (!one) continue;
		if (one.id && ids.has(one.id)) delete one.id;
		if (one.id) ids.add(one.id);
		out.push(one);
		if (out.length === CONDITION_MAX) break;
	}
	return out;
}

/** 界面、外部请求与旧记录交来的条件；predicate 不合形状的整条丢弃。 */
export function draftsOf(raw: unknown): DraftCondition[] {
	return listOf<DraftCondition>(raw, (entry) => {
		const head = headOf(entry);
		const parsed = predicateSchema.safeParse(entry.predicate);
		return head && parsed.success ? { ...head, predicate: parsed.data } : null;
	});
}

/** 模型在工具里写的条件；where 能不能用由解析时说明，不在这里丢。 */
export function whereDraftsOf(raw: unknown): WhereDraft[] {
	return listOf<WhereDraft>(raw, (entry) => {
		const head = headOf(entry);
		const where = typeof entry.where === "string" ? entry.where.trim() : "";
		if (!head || !where) return null;
		const params = Object.entries(entry.params ?? {}).filter(
			(pair): pair is [string, Scalar] =>
				typeof pair[1] === "string" || typeof pair[1] === "number",
		);
		return {
			...head,
			where,
			...(params.length > 0 && { params: Object.fromEntries(params) }),
		};
	});
}

export function newConditionId(): string {
	return crypto.randomUUID().replaceAll("-", "").slice(0, 8);
}

export function withIds(drafts: readonly DraftCondition[]): QueryCondition[] {
	return drafts.map((d) => ({ ...d, id: d.id ?? newConditionId() }));
}

export function contentKey(c: DraftCondition): string {
	return JSON.stringify([
		c.mode,
		c.from,
		c.seek ? [c.seek.patterns, c.seek.criterion ?? null] : null,
		predicateKey(c.predicate),
		c.minMonths ?? null,
	]);
}

/** 编号由内容算出：同样的关键词每次得到同一条条件。 */
export function identified(draft: DraftCondition): QueryCondition {
	return { ...draft, id: `c${hashOf(contentKey(draft))}` };
}

export function identityKey(c: QueryCondition): string {
	return `${c.id}\u0001${contentKey(c)}`;
}

export function withOff<C extends Head>(c: C, off: "user" | null): C {
	const { off: _off, ...rest } = c;
	return (off ? { ...rest, off } : rest) as C;
}

export function labelsInSentence(
	conditions: readonly Pick<QueryCondition, "label" | "mode">[],
): string {
	return conditions
		.map((c) =>
			c.mode === "must" ? c.label : `${c.label}（${MODE_NAME[c.mode]}）`,
		)
		.join("、");
}
