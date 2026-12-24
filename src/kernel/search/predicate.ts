/** 搜索条件的唯一事实：一棵封闭的判断树。执行用的 SQL、给模型看的 SQL 与给 HR 看的说明都由它推出。 */
import { z } from "zod";

/** 子查询里能数、能查的记录；都按人（面试与轮次之间按流程）自动与外层关联。 */
export const RECORD_NAMES = [
	"person",
	"experience",
	"education",
	"rating",
	"status",
	"touch",
	"interview",
	"interview_round",
] as const;
export type RecordName = (typeof RECORD_NAMES)[number];

export const COMPARE_OPS = ["=", "<>", "<", "<=", ">", ">="] as const;
export type CompareOp = (typeof COMPARE_OPS)[number];

export const DATE_UNITS = ["day", "month", "year"] as const;
type DateUnit = (typeof DATE_UNITS)[number];

export const AGGREGATES = ["sum", "avg", "min", "max"] as const;
type AggregateFn = (typeof AGGREGATES)[number];

export const ARRAY_OPS = ["overlap", "contains", "excludes"] as const;
type ArrayOp = (typeof ARRAY_OPS)[number];

export type Scalar = string | number;

/** 缺省指所在这一层的那一行；up 指再往外几层的那一行；hit 指经历条件里的命中 h，而不是经历本身。 */
export type Ref = { col: string; hit?: true; up?: number };

/** 相对今天的日期。 */
export type Today = { today: number; unit: DateUnit };

/** 另一列；日期列的 plus 是天数，整数列是数值。 */
export type RefValue = { ref: Ref; plus?: number };

export type Operand = Scalar | Today | RefValue;

/** 一组记录：哪种记录、哪条流、每一行要满足什么。 */
type Records = { relation: RecordName; stream?: string; where: Predicate };

/** 拿一列去判断。includeNull 只用在否定的判断上：这一列没填的也算符合；不写时没填的不算。 */
type OnColumn = Ref & { includeNull?: true };

type Matching = {
	pattern: string;
	caseInsensitive?: true;
	negated?: true;
};

type ColumnTest = OnColumn &
	(
		| { kind: "compare"; op: CompareOp; value: Operand }
		| { kind: "in"; values: Scalar[]; negated?: true }
		| ({ kind: "like" } & Matching)
		| ({ kind: "regex" } & Matching)
		| { kind: "array"; op: ArrayOp; values: string[] }
		/** 与某一档比高低；不写 stream 时按这一行自己的流。 */
		| { kind: "scale"; op: CompareOp; value: string; stream?: string }
	);

export type Predicate =
	| { kind: "true" }
	| { kind: "and" | "or"; items: Predicate[] }
	| { kind: "not"; item: Predicate }
	| ColumnTest
	| (Ref & { kind: "null"; isNull: boolean })
	| (Records & { kind: "exists"; negated?: true })
	| (Records & {
			kind: "count";
			op: CompareOp;
			value: number;
			distinct?: string;
	  })
	| (Records & {
			kind: "aggregate";
			fn: AggregateFn;
			col: string;
			op: CompareOp;
			value: Operand;
	  });

export type PredicateOf<K extends Predicate["kind"]> = Extract<
	Predicate,
	{ kind: K }
>;

export const TRUE: Predicate = { kind: "true" };

export const isToday = (v: Operand): v is Today =>
	typeof v === "object" && "today" in v;
export const isRef = (v: Operand): v is RefValue =>
	typeof v === "object" && "ref" in v;

export const allOf = (items: readonly Predicate[]): Predicate =>
	canonical({ kind: "and", items: [...items] });
export const anyOf = (items: readonly Predicate[]): Predicate =>
	canonical({ kind: "or", items: [...items] });

export const FLIPPED: Record<CompareOp, CompareOp> = {
	"=": "=",
	"<>": "<>",
	"<": ">",
	"<=": ">=",
	">": "<",
	">=": "<=",
};

const OPPOSITE: Record<CompareOp, CompareOp> = {
	"=": "<>",
	"<>": "=",
	"<": ">=",
	"<=": ">",
	">": "<=",
	">=": "<",
};

const refOf = ({ col, hit, up }: Ref): Ref => ({
	col,
	...(hit && { hit }),
	...(up && { up }),
});

/** 「不是、不含」这一类判断：没填的算不算符合，只有它们需要另说。 */
export function isNegative(p: Predicate): p is ColumnTest {
	switch (p.kind) {
		case "compare":
		case "scale":
			return p.op === "<>";
		case "in":
		case "like":
		case "regex":
			return p.negated === true;
		case "array":
			return p.op === "excludes";
		default:
			return false;
	}
}

const onColumn = (p: ColumnTest): OnColumn => ({
	...refOf(p),
	...(p.includeNull && isNegative(p) && { includeNull: true }),
});

/** 「没填，或者不是…」并进否定判断自己的 includeNull，同一列上的几个否定判断一起带上。 */
function blanksFolded(items: readonly Predicate[]): Predicate[] {
	const column = (p: Ref) => stable(refOf(p));
	const negatives = new Set(items.filter(isNegative).map(column));
	const blank = new Set(
		items
			.filter(
				(i) =>
					(i.kind === "null" && i.isNull) || (isNegative(i) && i.includeNull),
			)
			.map((i) => column(i as Ref))
			.filter((c) => negatives.has(c)),
	);
	return items
		.filter((i) => !(i.kind === "null" && i.isNull && blank.has(column(i))))
		.map((i) =>
			isNegative(i) && blank.has(column(i))
				? canonical({ ...i, includeNull: true })
				: i,
		);
}

function operandOf(value: Operand): Operand {
	if (isRef(value))
		return {
			ref: refOf(value.ref),
			...(value.plus && { plus: value.plus }),
		};
	return isToday(value) ? { today: value.today, unit: value.unit } : value;
}

const sameValue = (a: unknown, b: unknown) => stable(a) === stable(b);

function distinct<T>(values: readonly T[]): T[] {
	return values.filter(
		(v, i) => values.findIndex((o) => sameValue(o, v)) === i,
	);
}

/**
 * 同一个意思只有一种写法：展平且/或、去掉重复与恒真、把否定并进单项。
 * 只做 SQL 三值逻辑下等价的变换；保留各项的先后，说明按写的顺序展示。
 */
export function canonical(p: Predicate): Predicate {
	switch (p.kind) {
		case "true":
			return TRUE;
		case "and":
		case "or": {
			const items = p.items
				.map(canonical)
				.flatMap((i) => (i.kind === p.kind ? i.items : [i]));
			if (p.kind === "or" && items.some((i) => i.kind === "true")) return TRUE;
			const kept = distinct(
				p.kind === "or"
					? blanksFolded(items)
					: items.filter((i) => i.kind !== "true"),
			);
			const [only] = kept;
			if (!only) return TRUE;
			return kept.length === 1 ? only : { kind: p.kind, items: kept };
		}
		case "not":
			return negated(canonical(p.item));
		case "compare":
			return {
				kind: "compare",
				...onColumn(p),
				op: p.op,
				value: operandOf(p.value),
			};
		case "in": {
			const values = distinct(p.values);
			const [only] = values;
			if (values.length === 1 && only !== undefined)
				return {
					kind: "compare",
					...onColumn(p),
					op: p.negated ? "<>" : "=",
					value: only,
				};
			return {
				kind: "in",
				...onColumn(p),
				values,
				...(p.negated && { negated: true }),
			};
		}
		case "like":
		case "regex":
			return {
				kind: p.kind,
				...onColumn(p),
				pattern: p.pattern,
				...(p.caseInsensitive && { caseInsensitive: true }),
				...(p.negated && { negated: true }),
			};
		case "null":
			return { kind: "null", ...refOf(p), isNull: p.isNull };
		case "array": {
			const values = distinct(p.values);
			return {
				kind: "array",
				...onColumn(p),
				op: p.op === "contains" && values.length === 1 ? "overlap" : p.op,
				values,
			};
		}
		case "scale":
			return {
				kind: "scale",
				...onColumn(p),
				op: p.op,
				value: p.value,
				...(p.stream !== undefined && { stream: p.stream }),
			};
		case "exists":
			return {
				kind: "exists",
				...(p.negated && { negated: true }),
				...recordsOf(p),
			};
		case "count":
			return {
				kind: "count",
				op: p.op,
				value: p.value,
				...(p.distinct !== undefined && { distinct: p.distinct }),
				...recordsOf(p),
			};
		case "aggregate":
			return {
				kind: "aggregate",
				fn: p.fn,
				col: p.col,
				op: p.op,
				value: operandOf(p.value),
				...recordsOf(p),
			};
	}
}

/** 「这条流」从每行的要求里提出来单放：说明直接说「有一期绩效」，不必再列一行。 */
function recordsOf({ relation, stream, where }: Records): Records {
	const inner = canonical(where);
	const items = inner.kind === "and" ? inner.items : [inner];
	const pin =
		stream === undefined
			? items.find(
					(i): i is PredicateOf<"compare"> & { value: string } =>
						i.kind === "compare" &&
						i.col === "stream" &&
						!i.up &&
						i.op === "=" &&
						typeof i.value === "string",
				)
			: undefined;
	const pinned = stream ?? pin?.value;
	if (pinned === undefined) return { relation, where: inner };
	return {
		relation,
		stream: pinned,
		where: canonical(
			onOwnStream(
				{ kind: "and", items: items.filter((i) => i !== pin) },
				pinned,
			),
		),
	};
}

/** 档高和本条流自己的档比：已经限定了流，就不再重复写。 */
function onOwnStream(p: Predicate, stream: string): Predicate {
	if (p.kind === "and" || p.kind === "or")
		return { ...p, items: p.items.map((i) => onOwnStream(i, stream)) };
	if (p.kind === "not") return { ...p, item: onOwnStream(p.item, stream) };
	if (p.kind !== "scale" || p.up || p.stream !== stream) return p;
	const { stream: _same, ...own } = p;
	return own;
}

function negated(p: Predicate): Predicate {
	// 「没填，或者不是 X」反过来是「填了，并且是 X」：没填时明确不符合，与单说「是 X」时的说不准不同
	if (isNegative(p) && p.includeNull) return { kind: "not", item: p };
	const flip = (on: true | undefined) =>
		on ? undefined : { negated: true as const };
	switch (p.kind) {
		case "not":
			return p.item;
		case "compare":
		case "scale":
		case "count":
		case "aggregate":
			return { ...p, op: OPPOSITE[p.op] };
		case "null":
			return { ...p, isNull: !p.isNull };
		case "in":
		case "like":
		case "regex":
		case "exists": {
			const { negated: was, ...rest } = p;
			return canonical({ ...rest, ...flip(was) } as Predicate);
		}
		case "array":
			if (p.op === "contains") return { kind: "not", item: p };
			return { ...p, op: p.op === "overlap" ? "excludes" : "overlap" };
		default:
			return { kind: "not", item: p };
	}
}

/** 键按名排序后写成文本：数据库的 jsonb 读回来键序会变。 */
export function stable(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	return `{${Object.entries(value)
		.filter(([, v]) => v !== undefined)
		.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
		.join(",")}}`;
}

/** 内容标识：且/或的各项、取值的先后不影响。 */
export function predicateKey(p: Predicate): string {
	return stable(unordered(canonical(p)));
}

function unordered(p: Predicate): Predicate {
	const sorted = <T>(items: readonly T[]) =>
		items
			.map((item) => [stable(item), item] as const)
			.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([, item]) => item);
	switch (p.kind) {
		case "and":
		case "or":
			return { ...p, items: sorted(p.items.map(unordered)) };
		case "not":
			return { ...p, item: unordered(p.item) };
		case "in":
			return { ...p, values: sorted(p.values) };
		case "array":
			return { ...p, values: sorted(p.values) };
		case "exists":
		case "count":
		case "aggregate":
			return { ...p, where: unordered(p.where) };
		default:
			return p;
	}
}

const NODES_MAX = 200;
const DEPTH_MAX = 12;
export const VALUES_LIST_MAX = 100;
export const TEXT_VALUE_MAX = 200;

const column = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);
const ref = {
	col: column,
	hit: z.literal(true).optional(),
	up: z.int().min(0).max(DEPTH_MAX).optional(),
};
const text = z.string().max(TEXT_VALUE_MAX);
const scalar = z.union([text, z.number()]);
const operand = z.union([
	scalar,
	z.strictObject({ today: z.int(), unit: z.enum(DATE_UNITS) }),
	z.strictObject({ ref: z.strictObject(ref), plus: z.int().optional() }),
]);
const op = z.enum(COMPARE_OPS);
const on = z.literal(true).optional();
const onRef = { ...ref, includeNull: on };
const blankOnlyNegative = (p: ColumnTest) => !p.includeNull || isNegative(p);
const BLANK_ONLY_NEGATIVE = "includeNull 只能用在否定的判断上";
const node: z.ZodType<Predicate> = z.lazy(() => {
	const records = {
		relation: z.enum(RECORD_NAMES),
		stream: text.optional(),
		where: node,
	};
	return z.discriminatedUnion("kind", [
		z.strictObject({ kind: z.literal("true") }),
		z.strictObject({
			kind: z.enum(["and", "or"]),
			items: z.array(node).min(1).max(NODES_MAX),
		}),
		z.strictObject({ kind: z.literal("not"), item: node }),
		z
			.strictObject({
				kind: z.literal("compare"),
				...onRef,
				op,
				value: operand,
			})
			.refine(blankOnlyNegative, BLANK_ONLY_NEGATIVE),
		z
			.strictObject({
				kind: z.literal("in"),
				...onRef,
				values: z.array(scalar).min(1).max(VALUES_LIST_MAX),
				negated: on,
			})
			.refine(blankOnlyNegative, BLANK_ONLY_NEGATIVE),
		z
			.strictObject({
				kind: z.literal("like"),
				...onRef,
				pattern: text,
				caseInsensitive: on,
				negated: on,
			})
			.refine(blankOnlyNegative, BLANK_ONLY_NEGATIVE),
		z
			.strictObject({
				kind: z.literal("regex"),
				...onRef,
				pattern: text.min(1),
				caseInsensitive: on,
				negated: on,
			})
			.refine(blankOnlyNegative, BLANK_ONLY_NEGATIVE),
		z.strictObject({ kind: z.literal("null"), ...ref, isNull: z.boolean() }),
		z
			.strictObject({
				kind: z.literal("array"),
				...onRef,
				op: z.enum(ARRAY_OPS),
				values: z.array(text).min(1).max(VALUES_LIST_MAX),
			})
			.refine(blankOnlyNegative, BLANK_ONLY_NEGATIVE),
		z
			.strictObject({
				kind: z.literal("scale"),
				...onRef,
				op,
				value: text,
				stream: text.optional(),
			})
			.refine(blankOnlyNegative, BLANK_ONLY_NEGATIVE),
		z.strictObject({ kind: z.literal("exists"), ...records, negated: on }),
		z.strictObject({
			kind: z.literal("count"),
			...records,
			op,
			value: z.int().min(0),
			distinct: column.optional(),
		}),
		z.strictObject({
			kind: z.literal("aggregate"),
			...records,
			fn: z.enum(AGGREGATES),
			col: column,
			op,
			value: operand,
		}),
	]);
});

function childrenOf(p: Predicate): Predicate[] {
	switch (p.kind) {
		case "and":
		case "or":
			return p.items;
		case "not":
			return [p.item];
		case "exists":
		case "count":
		case "aggregate":
			return [p.where];
		default:
			return [];
	}
}

/** 判断里有没有哪一处看的是命中 h 的这一列，藏在子查询或比较的另一头也算。 */
export function usesHit(p: Predicate, col: string): boolean {
	const refs: Ref[] = [];
	if ("col" in p) refs.push(p);
	if ("value" in p && isRef(p.value)) refs.push(p.value.ref);
	return (
		refs.some((ref) => ref.hit === true && ref.col === col) ||
		childrenOf(p).some((child) => usesHit(child, col))
	);
}

function sizeOf(p: Predicate): { nodes: number; depth: number } {
	const inner = childrenOf(p).map(sizeOf);
	return {
		nodes: inner.reduce((n, i) => n + i.nodes, 1),
		depth: 1 + Math.max(0, ...inner.map((i) => i.depth)),
	};
}

/** 判断树是不是在节点数与深度上限内。 */
export function fitsLimits(p: Predicate): boolean {
	const { nodes, depth } = sizeOf(p);
	return nodes <= NODES_MAX && depth <= DEPTH_MAX;
}

/** 外来的树先核对形状再归一；列与关系是否存在、类型是否对得上由数据库层核对。 */
export const predicateSchema = node
	.transform(canonical)
	.refine(fitsLimits, "条件太复杂");
