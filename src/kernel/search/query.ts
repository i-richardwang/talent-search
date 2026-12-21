import { boundedText } from "../text";
import { CONDITION_MAX, MODES, type Mode, sortedEntries } from "./condition";
import { MODE_NAME } from "./condition-label";

/** 模型写的 where 的长度上限，沙箱执行与条件校验共用。 */
export const WHERE_MAX = 2_000;

/** patterns 为空时由 where 圈定全部候选段；无 criterion 时召回即生效。 */
export type Seek = { patterns: string[]; criterion?: string };

export type QueryCondition = {
	id: string;
	label: string;
	mode: Mode;
	off?: "user";
	from: "experience" | "person";
	seek?: Seek;
	where: string;
	params?: Record<string, string | number>;
	minMonths?: number;
};

export type Query = { conditions: QueryCondition[] };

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

function activeOf(query: Query): QueryCondition[] {
	return query.conditions.filter((c) => !c.off);
}

export function rolesOf(query: Query): Roles {
	const roles: Roles = {
		claims: [],
		gates: [],
		prefer: [],
		excludes: [],
		vetoes: [],
	};
	for (const c of activeOf(query)) {
		if (c.mode === "exclude")
			if (c.seek?.criterion) roles.vetoes.push(c as Veto);
			else roles.excludes.push(c as Exclusion);
		else if (isClaim(c)) roles.claims.push(c);
		else if (c.mode === "must") roles.gates.push(c as Gate);
		else roles.prefer.push(c as Gate);
	}
	return roles;
}

const PARAMS_MAX = 12;

const PATTERNS_MAX = 24;
const PATTERN_MAX = 120;
const CRITERION_MAX = 600;

const MONTHS_MAX = 600;

const ID = /^[\w-]{1,64}$/;
const NAME = /^[a-z_][a-z0-9_]{0,23}$/i;

export type DraftCondition = Omit<QueryCondition, "id"> & { id?: string };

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

function paramsOf(raw: unknown): QueryCondition["params"] {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string | number> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (!NAME.test(key)) continue;
		if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
		else if (typeof value === "string" && value.length <= 200) out[key] = value;
		if (Object.keys(out).length === PARAMS_MAX) break;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function draftOf(raw: unknown): DraftCondition | null {
	const entry = (raw ?? {}) as Record<string, unknown>;
	const label = boundedText(entry.label);
	const mode = MODES.find((m) => m === entry.mode);
	const from =
		entry.from === "experience" || entry.from === "person" ? entry.from : null;
	const where = typeof entry.where === "string" ? entry.where.trim() : "";
	if (!label || !mode || !from || !where || where.length > WHERE_MAX)
		return null;
	if (from === "person" && mode === "exclude") return null;
	const id =
		typeof entry.id === "string" && ID.test(entry.id) ? entry.id : null;
	const seek = from === "experience" ? seekOf(entry.seek) : undefined;
	if (from === "experience" && entry.seek !== undefined && !seek) return null;
	const params = paramsOf(entry.params);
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
		where,
		...(params && { params }),
		...(minMonths && { minMonths }),
	};
}

export function draftsOf(raw: unknown): DraftCondition[] {
	const out: DraftCondition[] = [];
	const ids = new Set<string>();
	for (const item of Array.isArray(raw) ? raw : []) {
		const draft = draftOf(item);
		if (!draft) continue;
		if (draft.id && ids.has(draft.id)) delete draft.id;
		if (draft.id) ids.add(draft.id);
		out.push(draft);
		if (out.length === CONDITION_MAX) break;
	}
	return out;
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
		c.where,
		c.params ? sortedEntries(c.params) : null,
		c.minMonths ?? null,
	]);
}

export function identityKey(c: QueryCondition): string {
	return `${c.id}\u0001${contentKey(c)}`;
}

export function withOff<C extends DraftCondition>(c: C, off: "user" | null): C {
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
