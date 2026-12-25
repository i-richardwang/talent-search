import { z } from "zod";
import { DomainError } from "../errors";
import { STRONG_ROUTES } from "../experience";
import { hashOf } from "../hash";
import { boundedText } from "../text";
import { MODE_NAME } from "./condition-label";
import {
	allOf,
	fitsLimits,
	type Predicate,
	predicateKey,
	predicateSchema,
	type Scalar,
	TRUE,
	usesHit,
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
	/** user 是 HR 自己停用的，可以再启用；legacy 是旧写法换不成判断树的，只留着名称，不能启用。 */
	off?: "user" | "legacy";
	from: "experience" | "person";
	seek?: Seek;
	minMonths?: number;
};

export type QueryCondition = Head & { id: string; predicate: Predicate };

/** 一次搜索的全部条件；关键词、AI、命令行与历史记录都是这一种形状。 */
export type SearchSpec = {
	conditions: QueryCondition[];
	/** 同一判据在送审前遮掉了不同的检索词时不能共用结论。只存遮词规则摘要。 */
	assessmentMask?: string;
};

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

/** 带判据的排除：是否踩中要靠核验，不参与圈定候选，看完确认没踩中的人才进名单。 */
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

/** 换不成判断树的旧条件：不参与检索，也没有内容可以启用。 */
export const isLegacy = (c: Pick<Head, "off">) => c.off === "legacy";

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
const MONTHS_PROBLEM = `minMonths 写 1 到 ${MONTHS_MAX} 的整数；不限就不写`;

const shapeProblem = (what: string) => ({
	error: (issue: z.core.$ZodRawIssue) =>
		issue.code === "unrecognized_keys"
			? `${what}里有用不上的栏位：${issue.keys.join("、")}`
			: `${what}的写法不对`,
});

const ID = /^[\w-]{1,64}$/;

const seek = z
	.strictObject(
		{
			patterns: z
				.array(
					z
						.string("patterns 里只能是文字")
						.trim()
						.min(1, "patterns 里有空的正则")
						.max(PATTERN_MAX, `patterns 里单条正则最多 ${PATTERN_MAX} 字`),
					"seek 的 patterns 要写成一组正则",
				)
				.max(PATTERNS_MAX, `patterns 最多 ${PATTERNS_MAX} 条正则`)
				.default([]),
			criterion: z
				.string("criterion 要写成文字")
				.trim()
				.max(CRITERION_MAX, `criterion 最多 ${CRITERION_MAX} 字`)
				.optional(),
		},
		shapeProblem("seek"),
	)
	.transform(
		({ patterns, criterion }): Seek => ({
			patterns: [...new Set(patterns)],
			...(criterion && { criterion }),
		}),
	)
	.refine(
		({ patterns, criterion }) => patterns.length > 0 || criterion,
		"seek 的 patterns 和 criterion 至少写一样",
	);

const head = {
	label: z
		.string("缺少 label")
		.transform((text) => boundedText(text) ?? "")
		.refine((text) => text, "缺少 label"),
	mode: z.enum(MODES, `mode 只能是 ${MODES.join("、")}`),
	off: z.enum(["user", "legacy"], "off 只能是 user 或 legacy").optional(),
	from: z.enum(["experience", "person"], "from 只能是 experience 或 person"),
	seek: seek.optional(),
	minMonths: z
		.int(MONTHS_PROBLEM)
		.min(1, MONTHS_PROBLEM)
		.max(MONTHS_MAX, MONTHS_PROBLEM)
		.optional(),
};

/** 排除说的是不要有某一段经历的人：人的条件与要求累计年限的条件都没有这一档。 */
export function allowedModes({
	from,
	minMonths,
}: Pick<Head, "from" | "minMonths">): readonly Mode[] {
	return from === "person" || minMonths
		? MODES.filter((mode) => mode !== "exclude")
		: MODES;
}

/** 哪些栏位能一起写；写在用不上的地方不替人去掉，去掉了条件的意思就变了。 */
function misplaced(c: Head): string | null {
	const { from, mode, seek, minMonths } = c;
	if (!allowedModes(c).includes(mode))
		return from === "person"
			? "exclude 只用于 experience"
			: "exclude 不写 minMonths：排除按单段时长算，写进 where，例如 e.months >= 12";
	if (from === "person" && (seek || minMonths))
		return "seek、minMonths 只写在 experience 上";
	return null;
}

const draftCondition = z
	.strictObject({ ...head, predicate: predicateSchema }, shapeProblem("条件"))
	.superRefine((c, ctx) => {
		const problem =
			misplaced(c) ??
			(isLegacy(c) && (c.seek || c.minMonths || c.predicate.kind !== "true")
				? "停用的旧条件只留名称，不带内容"
				: null);
		if (problem) ctx.addIssue(problem);
	});

const whereDraft = z
	.strictObject(
		{
			...head,
			where: z
				.string("缺少 where；不限就写 true")
				.trim()
				.min(1, "where 是空的；不限就写 true"),
			params: z
				.record(
					z.string(),
					z.union([z.string(), z.number()], "params 里只能是文字或数字"),
					"params 要写成 {名字: 取值}",
				)
				.optional(),
		},
		shapeProblem("条件"),
	)
	.superRefine((c, ctx) => {
		const problem = misplaced(c);
		if (problem) ctx.addIssue(problem);
	});

type Read<T> = { ok: true; value: T } | { ok: false; problem: string };

function fieldsOf(raw: unknown): Record<string, unknown> {
	return raw && typeof raw === "object" && !Array.isArray(raw)
		? (raw as Record<string, unknown>)
		: {};
}

/** 编号只用来认条件，不合规的当没写，由调用方另发；其余任何一项不合规，整条都不收，并说明是哪一项。 */
function read<T>(
	schema: z.ZodType<T>,
	raw: unknown,
): Read<T & { id?: string }> {
	const { id, ...entry } = fieldsOf(raw);
	const parsed = schema.safeParse(entry);
	if (!parsed.success)
		return {
			ok: false,
			problem: [...new Set(parsed.error.issues.map((i) => i.message))].join(
				"；",
			),
		};
	const known = typeof id === "string" && ID.test(id) ? { id } : {};
	return { ok: true, value: { ...known, ...parsed.data } };
}

export const readDraft = (raw: unknown): Read<DraftCondition> =>
	read(draftCondition, raw);

/** 模型在工具里写的条件；where 能不能用由解析时说明。 */
export const readWhereDraft = (raw: unknown): Read<WhereDraft> =>
	read(whereDraft, raw);

/** 界面与外部请求交来的条件：有一条读不了就整份拒收，不悄悄去掉，否则名单会不声不响地变宽。 */
export function draftsOf(raw: unknown): DraftCondition[] {
	if (!Array.isArray(raw)) throw new DomainError("查询格式无效");
	if (raw.length > CONDITION_MAX)
		throw new DomainError(
			`一次搜索最多 ${CONDITION_MAX} 条条件，现在有 ${raw.length} 条`,
		);
	return raw.map((entry, i) => {
		const draft = readDraft(entry);
		if (draft.ok) return draft.value;
		const label = boundedText(fieldsOf(entry).label);
		throw new DomainError(
			`${label ? `搜索条件「${label}」` : `第 ${i + 1} 条搜索条件`}无效，请去掉后重新添加`,
		);
	});
}

/** 旧条件换不成判断树时留下的样子：名称、强度、来源与编号照旧，内容不留。 */
export function legacyCondition(raw: unknown): DraftCondition {
	const { id, label, mode, from } = fieldsOf(raw);
	const kept = MODES.find((m) => m === mode) ?? "must";
	const ofPerson =
		from === "person" && allowedModes({ from: "person" }).includes(kept);
	return {
		...(typeof id === "string" && ID.test(id) && { id }),
		label: boundedText(label) ?? "没有名称的条件",
		mode: kept,
		off: "legacy",
		from: ofPerson ? "person" : "experience",
		predicate: TRUE,
	};
}

export function newConditionId(): string {
	return crypto.randomUUID().replaceAll("-", "").slice(0, 8);
}

export function withIds(drafts: readonly DraftCondition[]): QueryCondition[] {
	const used = new Set<string>();
	return drafts.map((d) => {
		const id = d.id && !used.has(d.id) ? d.id : newConditionId();
		used.add(id);
		return { ...d, id };
	});
}

/** 一条条件说的是什么：找谁、怎么认。必须、加分还是排除，停没停用，叫什么名字，都是怎么用它，不算在内。 */
export function whatKey(c: DraftCondition): string {
	// 旧条件的内容已经读不出来，只和同名的旧条件算一样，不和任何能用的条件算一样
	if (isLegacy(c)) return JSON.stringify([c.off, c.from, c.label]);
	return JSON.stringify([
		c.from,
		c.seek ? [c.seek.patterns, c.seek.criterion ?? null] : null,
		predicateKey(c.predicate),
		c.minMonths ?? null,
	]);
}

/** 说的一样、用法也一样。 */
export const contentKey = (c: DraftCondition): string =>
	`${c.mode}\u0001${whatKey(c)}`;

/** 编号由内容算出：同样的关键词每次得到同一条条件。 */
export function identified(draft: DraftCondition): QueryCondition {
	return { ...draft, id: `c${hashOf(contentKey(draft))}` };
}

/** 还是原来那一条，内容也没动过；只换了用法的仍算同一条，手工切换和 AI 切换一个样。 */
export const identityKey = (c: QueryCondition): string =>
	`${c.id}\u0001${whatKey(c)}`;

/** 停用或启用一条条件；换不成的旧条件没有内容可启用，原样返回。 */
export function withOff<C extends Head>(c: C, off: "user" | null): C {
	if (isLegacy(c)) return c;
	const { off: _off, ...rest } = c;
	return (off ? { ...rest, off } : rest) as C;
}

export function withMode(c: QueryCondition, mode: Mode): QueryCondition {
	return { ...c, mode };
}

const ON_STRONG_ROUTES: Predicate = {
	kind: "in",
	col: "route",
	hit: true,
	values: [...STRONG_ROUTES],
};

/**
 * 条件实际执行的判断。条件里只存说过的要求；按词排除、命中即生效又没说看哪几处时，只认任职记录、岗位与技能，
 * 不因原文、部门或公司名里带到一句就把人排除。执行与条件说明都从这里取。
 */
export function effectivePredicate({
	mode,
	seek,
	predicate,
}: Pick<QueryCondition, "mode" | "seek" | "predicate">): Predicate {
	const byWords = mode === "exclude" && seek && !seek.criterion;
	return byWords && matchesAnywhere({ seek, predicate })
		? onStrongRoutes(predicate)
		: predicate;
}

const onStrongRoutes = (predicate: Predicate) =>
	allOf([predicate, ON_STRONG_ROUTES]);

/** 按字面找、又没说看哪几处：原文、部门与公司名里带到的也算。 */
export const matchesAnywhere = ({
	seek,
	predicate,
}: Pick<QueryCondition, "seek" | "predicate">): boolean =>
	(seek?.patterns.length ?? 0) > 0 && !usesHit(predicate, "route");

/** 能不能按 HR 主动收窄改写成只看强证据，且改完的判断树仍符合复杂度上限。 */
export const canNarrowToStrongRoutes = (
	c: Pick<QueryCondition, "seek" | "predicate">,
): boolean => matchesAnywhere(c) && fitsLimits(onStrongRoutes(c.predicate));

/** HR 主动收窄：只看写在任职记录、岗位与技能上的。 */
export const withStrongRoutes = (c: QueryCondition): QueryCondition => ({
	...c,
	predicate: onStrongRoutes(c.predicate),
});

export function labelsInSentence(
	conditions: readonly Pick<QueryCondition, "label" | "mode">[],
): string {
	return conditions
		.map((c) =>
			c.mode === "must" ? c.label : `${c.label}（${MODE_NAME[c.mode]}）`,
		)
		.join("、");
}
