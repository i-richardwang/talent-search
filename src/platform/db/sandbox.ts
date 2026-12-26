import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { loadModule, parseSync, type ScanToken, scanSync } from "libpg-query";
import type { ModuleSet } from "#/kernel/modules";
import { type CatalogRelation, HIT } from "#/kernel/search/catalog";
import {
	AGGREGATES,
	type CompareOp,
	canonical,
	FLIPPED,
	type Operand,
	type Predicate,
	type PredicateOf,
	predicateSchema,
	RECORD_NAMES,
	type Ref,
	type Scalar,
	type Today,
	TRUE,
} from "#/kernel/search/predicate";
import {
	type DraftCondition,
	WHERE_MAX,
	type WhereDraft,
} from "#/kernel/search/query";
import { enabledModules } from "#/platform/runtime/deployment";
import { activeCatalog } from "./catalog";
import { catalogSchema } from "./catalog-schema";
import { QUERY_ROLE } from "./migrations";
import {
	type Column,
	columnIn,
	compilePredicate,
	isProcessPair,
	KEY_ONLY,
	type PredicateFault,
	PredicateRejected,
	type PredicateScope,
	reject,
	relationIn,
	scopeOf,
} from "./predicate-sql";
import { ensureSchemaReady } from "./ready";
import type { DbExecutor } from "./snapshot";

const PARAM_TEXT_MAX = 200;
const STATEMENT_TIMEOUT = "20s";
const WORK_MEM = "64MB";

type Params = Readonly<Record<string, Scalar>>;

type ParsedWhere =
	| { ok: true; predicate: Predicate }
	| ({ ok: false } & PredicateFault);

type AnyNode = Record<string, unknown>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function names(value: unknown): string[] {
	return list(value).map((n) => {
		const s = (n as { String?: { sval?: string } }).String?.sval;
		if (s === undefined) reject("名字里只能是普通标识符");
		return s;
	});
}

function unwrap(node: unknown): [string, AnyNode] {
	const entries = Object.entries((node ?? {}) as AnyNode);
	const [entry] = entries;
	if (entries.length !== 1 || !entry) reject("语法树里有读不懂的部分");
	return [entry[0], (entry[1] ?? {}) as AnyNode];
}

/** 一层可见的行；同一个子查询里连接的几个关系各占一层，后一个嵌在前一个里面。 */
type Frame = { alias: string; hit?: string; relation: CatalogRelation };

type Aggregate = (op: CompareOp, value: Operand) => Predicate;

type Term =
	| { t: "const"; value: Scalar }
	| ({ t: "today" } & Today)
	| { t: "interval"; amount: number; unit: Today["unit"] }
	| { t: "column"; ref: Ref; column: Column; plus: number; blank: boolean }
	| { t: "array"; values: Scalar[] }
	/** own：流取自哪一层那一行自己的 stream。 */
	| { t: "scale"; value: string; stream?: string; own?: number }
	| { t: "aggregate"; of: Aggregate };

const COMPARES: Readonly<Record<string, CompareOp>> = {
	"=": "=",
	"<>": "<>",
	"!=": "<>",
	"<": "<",
	"<=": "<=",
	">": ">",
	">=": ">=",
};

const NOT_EXISTS_HINT = "「每一段都…」写成 not exists (… and not …)";

/** 常见但翻不成条件的函数，告诉模型换成哪种写法。 */
const FUNCTION_HINTS: Readonly<Record<string, string>> = {
	lower: "不分大小写用 ilike",
	upper: "不分大小写用 ilike",
	strpos: "包含某个词用 ilike",
	position: "包含某个词用 ilike",
	starts_with: "以某个词开头用 ilike '词%'",
	left: "以某个词开头用 ilike '词%'",
	right: "以某个词结尾用 ilike '%词'",
	substr: "按内容匹配用 ilike 或正则",
	substring: "按内容匹配用 ilike 或正则",
	length: "不支持按字数筛",
	char_length: "不支持按字数筛",
	date_trunc: "日期列直接和写好的日期比，例如 '2024-01-01'",
	date_part: "日期列直接和写好的日期比，例如 '2024-01-01'",
	extract: "日期列直接和写好的日期比，例如 '2024-01-01'",
	age: "相对日期写成 current_date - interval '3 years'",
	now: "今天写 current_date",
	to_date: "日期直接写成 '2024-01-01'",
	make_date: "日期直接写成 '2024-01-01'",
	make_interval: "时间长度写成 interval '3 years'",
	bool_and: NOT_EXISTS_HINT,
	every: NOT_EXISTS_HINT,
	bool_or: "「有一段…」写成 exists (…)",
	array_agg: "列表用 exists 或 count 表达",
	string_agg: "列表用 exists 或 count 表达",
	array_length: "不支持按一组取值的个数筛",
	cardinality: "不支持按一组取值的个数筛",
};

const NODE_HINTS: Readonly<Record<string, string>> = {
	CaseExpr: "不支持 case：把每种情况用 and、or 写出来",
	BooleanTest: "不写 is true / is false：直接写判断，要反过来就加 not",
	MinMaxExpr: "不支持 greatest / least：拆成几个比较用 and、or 连接",
	A_Indirection: "不支持按下标取值：用 :v = any(列)",
	RowExpr: "一次只比一列",
};

const LATEST_HINT =
	"子查询不能取某一行的值来比：改写成 exists；「最近一期」写成 exists (… and not exists (同一条流里期末更晚的一期))";

const TYPES: Readonly<Record<string, "number" | "text" | "date" | "interval">> =
	{
		int2: "number",
		int4: "number",
		int8: "number",
		int: "number",
		integer: "number",
		bigint: "number",
		smallint: "number",
		numeric: "number",
		decimal: "number",
		float4: "number",
		float8: "number",
		real: "number",
		text: "text",
		varchar: "text",
		date: "date",
		interval: "interval",
	};

const INTERVAL_UNITS: readonly [RegExp, Today["unit"], number][] = [
	[/^(years?|y)$/, "year", 1],
	[/^(mons?|months?)$/, "month", 1],
	[/^(weeks?|w)$/, "day", 7],
	[/^(days?|d)$/, "day", 1],
];

function intervalOf(written: string): Term {
	const m = /^\s*(\d{1,5})\s*([a-z]+)\s*$/i.exec(written);
	const unit = INTERVAL_UNITS.find(([re]) =>
		re.test(m?.[2]?.toLowerCase() ?? ""),
	);
	if (!m || !unit)
		return reject(
			`时间长度「${written}」读不懂：写成一个数加单位，例如 '3 years'、'18 months'、'30 days'`,
		);
	return { t: "interval", amount: Number(m[1]) * unit[2], unit: unit[1] };
}

function typeOf(node: unknown): {
	type: "number" | "text" | "date" | "interval";
	array: boolean;
} {
	const body = (node ?? {}) as AnyNode;
	const parts = names(body.names);
	const last = parts.at(-1) ?? "";
	const known =
		(parts.length === 1 || (parts.length === 2 && parts[0] === "pg_catalog")) &&
		Object.hasOwn(TYPES, last)
			? TYPES[last]
			: undefined;
	return known
		? { type: known, array: list(body.arrayBounds).length > 0 }
		: reject(`不允许的类型：${parts.join(".")}`);
}

function numberOf(value: Scalar): number {
	const n =
		typeof value === "number" ? value : Number(value.trim() || Number.NaN);
	return Number.isFinite(n) ? n : reject(`「${value}」不是数字`);
}

/** 把模型写的 where 翻成判断树。翻不出来的写法当场拒绝并说明怎么改写，不存在「执行得了但说不清」的条件。 */
class Lowering {
	constructor(
		private readonly relations: ReadonlyMap<string, CatalogRelation>,
		private readonly bindings: readonly Scalar[],
		private readonly unavailable: Readonly<Record<string, string>>,
	) {}

	condition(node: unknown, frames: readonly Frame[]): Predicate {
		const [type, body] = unwrap(node);
		switch (type) {
			case "BoolExpr": {
				const items = list(body.args).map((a) => this.condition(a, frames));
				if (body.boolop === "NOT_EXPR")
					return { kind: "not", item: items[0] ?? TRUE };
				return { kind: body.boolop === "OR_EXPR" ? "or" : "and", items };
			}
			case "A_Expr":
				return this.comparison(body, frames);
			case "NullTest": {
				const term = this.term(body.arg, frames);
				if (term.t !== "column" || term.plus || term.blank)
					return reject("is null 只能判断一列；没有记录写成 not exists");
				return {
					kind: "null",
					...term.ref,
					isNull: body.nulltesttype === "IS_NULL",
				};
			}
			case "SubLink":
				if (body.subLinkType === "EXISTS_SUBLINK")
					return this.exists(unwrap(body.subselect)[1], frames);
				return reject(
					body.subLinkType === "EXPR_SUBLINK"
						? "子查询的结果要和一个数或日期比；判断有没有写成 exists"
						: "列 in (子查询) 写成 exists (select 1 from … where …)",
				);
			case "A_Const": {
				const value = (body.boolval as AnyNode | undefined)?.boolval;
				if (value === true) return TRUE;
				return reject("这里要写一个判断；不限就写 true");
			}
			default: {
				const term = this.term(node, frames);
				return reject(
					term.t === "column"
						? `${term.ref.col} 要写成一个判断，例如 = 某个值`
						: "这里要写一个判断",
				);
			}
		}
	}

	private term(node: unknown, frames: readonly Frame[]): Term {
		const [type, body] = unwrap(node);
		switch (type) {
			case "A_Const":
				return { t: "const", value: constant(body) };
			case "ParamRef":
				return {
					t: "const",
					value: this.bindings[Number(body.number) - 1] as Scalar,
				};
			case "ColumnRef":
				return {
					t: "column",
					...this.column(body, frames),
					plus: 0,
					blank: false,
				};
			case "SQLValueFunction":
				if (body.op !== "SVFOP_CURRENT_DATE") reject("今天写 current_date");
				return { t: "today", today: 0, unit: "day" };
			case "TypeCast":
				return this.cast(body, frames);
			case "A_Expr":
				return this.arithmetic(body, frames);
			case "A_ArrayExpr":
				return {
					t: "array",
					values: list(body.elements).map((e) => this.constantOf(e, frames)),
				};
			case "CoalesceExpr": {
				const [first, second, ...rest] = list(body.args);
				const inner = this.term(first, frames);
				const blank = rest.length === 0 && this.term(second, frames);
				if (
					inner.t !== "column" ||
					!blank ||
					blank.t !== "const" ||
					blank.value !== ""
				)
					return reject(
						"coalesce 只用于 coalesce(列, '') like / ilike；没填的也要算时写成 (列 is null or 列 <> …)",
					);
				return { ...inner, blank: true };
			}
			case "SubLink":
				return body.subLinkType === "EXPR_SUBLINK"
					? this.scalar(unwrap(body.subselect)[1], frames)
					: reject("子查询写成 exists (select 1 from … where …)");
			case "FuncCall":
				return refuseFunction(body);
			default:
				return reject(NODE_HINTS[type] ?? `不允许的写法：${type}`);
		}
	}

	private constantOf(node: unknown, frames: readonly Frame[]): Scalar {
		const term = this.term(node, frames);
		return term.t === "const" ? term.value : reject("这里只能写固定的取值");
	}

	private cast(body: AnyNode, frames: readonly Frame[]): Term {
		const { type, array } = typeOf(body.typeName);
		const inner = this.term(body.arg, frames);
		if (inner.t === "column")
			return reject(`不能转换 ${inner.ref.col} 的类型：直接和同类型的值比`);
		if (array)
			return inner.t === "array" ? inner : reject("一组取值写成 array[:a, :b]");
		if (inner.t === "today" && type === "date") return inner;
		if (inner.t !== "const") return reject("只有固定的取值可以标类型");
		if (type === "interval") return intervalOf(String(inner.value));
		return {
			t: "const",
			value: type === "number" ? numberOf(inner.value) : String(inner.value),
		};
	}

	/** 只认得三种加减：今天加减时间长度、列加减天数或数、数与数。 */
	private arithmetic(body: AnyNode, frames: readonly Frame[]): Term {
		const [op = ""] = names(body.name);
		if (body.kind !== "AEXPR_OP" || !["+", "-", "*"].includes(op))
			return reject(`这里不能用 ${op || "这种运算"}：先把数算好，再拿列去比`);
		const left = this.term(body.lexpr, frames);
		const right = this.term(body.rexpr, frames);
		if (left.t === "const" && right.t === "const") {
			const [a, b] = [numberOf(left.value), numberOf(right.value)];
			return {
				t: "const",
				value: op === "*" ? a * b : op === "+" ? a + b : a - b,
			};
		}
		if (op === "*") {
			const [length, times] =
				left.t === "interval" ? [left, right] : [right, left];
			if (length.t === "interval" && times.t === "const")
				return {
					...length,
					amount: whole(length.amount * numberOf(times.value)),
				};
		}
		const sign = op === "-" ? -1 : 1;
		const step =
			right.t === "interval"
				? { amount: right.amount, unit: right.unit }
				: right.t === "const"
					? { amount: whole(numberOf(right.value)), unit: "day" as const }
					: null;
		if (op !== "*" && step) {
			if (left.t === "today" && (left.today === 0 || left.unit === step.unit))
				return {
					t: "today",
					today: left.today + sign * step.amount,
					unit: step.unit,
				};
			if (left.t === "column" && !left.blank && step.unit === "day")
				return { ...left, plus: left.plus + sign * step.amount };
		}
		return reject(
			"不支持对列做这种运算：先把数或日期算好，再拿列直接去比；相隔几天写成 b.开始 = a.结束 + 1",
		);
	}

	private column(body: AnyNode, frames: readonly Frame[]) {
		if (list(body.fields).some((f) => unwrap(f)[0] === "A_Star"))
			return reject("不允许 * 列；计数写 count(*)");
		const parts = names(body.fields);
		const name = parts.at(-1) ?? "";
		if (parts.length > 2) return reject(`列引用写法不对：${parts.join(".")}`);
		const [alias] = parts.length === 2 ? parts : [undefined];
		if (alias === undefined && frames.length === 1)
			return reject(`列 ${name} 要带别名，例如 e.${name}`);
		for (let up = 0; up < frames.length; up++) {
			const frame = frames[frames.length - 1 - up] as Frame;
			const depth = up > 0 ? { up } : {};
			if (alias === undefined || frame.alias === alias)
				return {
					ref: { col: name, ...depth },
					column: columnIn(frame.relation, name),
				};
			if (frame.hit === alias)
				return {
					ref: { col: name, hit: true as const, ...depth },
					column: columnIn(HIT, name),
				};
		}
		return reject(
			this.unavailable[alias ?? ""] ?? `别名 ${alias} 在这里不能用`,
		);
	}

	private comparison(body: AnyNode, frames: readonly Frame[]): Predicate {
		const [op = ""] = names(body.name);
		const column = () => {
			const term = this.term(body.lexpr, frames);
			return term.t === "column" && !term.plus && !term.blank
				? term
				: reject("左边要写一列");
		};
		const right = () => list(unwrap(body.rexpr)[1].items);
		switch (body.kind) {
			case "AEXPR_OP":
			case "AEXPR_LIKE":
			case "AEXPR_ILIKE":
				return this.binary(
					this.term(body.lexpr, frames),
					op,
					this.term(body.rexpr, frames),
				);
			case "AEXPR_OP_ANY":
			case "AEXPR_OP_ALL":
				return this.quantified(body, op, frames);
			case "AEXPR_IN": {
				const { ref, column: declared } = column();
				return {
					kind: "in",
					...ref,
					values: right().map((v) =>
						fitted(declared, this.constantOf(v, frames)),
					),
					...(op === "<>" && { negated: true }),
				};
			}
			case "AEXPR_BETWEEN":
			case "AEXPR_NOT_BETWEEN": {
				const [low, high] = right().map((v) => this.term(v, frames));
				if (!low || !high) return reject("between 要写起止两个值");
				const outside = body.kind === "AEXPR_NOT_BETWEEN";
				return {
					kind: outside ? "or" : "and",
					items: [
						this.compare(column(), outside ? "<" : ">=", low),
						this.compare(column(), outside ? ">" : "<=", high),
					],
				};
			}
			case "AEXPR_DISTINCT":
			case "AEXPR_NOT_DISTINCT": {
				const { ref, column: declared } = column();
				const value = fitted(declared, this.constantOf(body.rexpr, frames));
				const differs = body.kind === "AEXPR_DISTINCT";
				return {
					kind: differs ? "or" : "and",
					items: [
						{ kind: "null", ...ref, isNull: differs },
						{ kind: "compare", ...ref, op: differs ? "<>" : "=", value },
					],
				};
			}
			default:
				return reject("不允许这种比较；用 =、in、between、ilike 这类写法");
		}
	}

	private binary(left: Term, op: string, right: Term): Predicate {
		const like = /^(!?)~~(\*?)$/.exec(op);
		const regex = /^(!?)~(\*?)$/.exec(op);
		if (like || regex) {
			const [, no, any] = (like ?? regex) as RegExpExecArray;
			if (left.t !== "column" || left.plus || (regex && left.blank))
				return reject("like 和正则的左边要写一列");
			if (right.t !== "const" || typeof right.value !== "string")
				return reject("like 和正则的右边要写固定的文字");
			const matching = {
				...left.ref,
				pattern: right.value,
				...(any && { caseInsensitive: true as const }),
			};
			if (left.blank) return blankAsText(matching, Boolean(no));
			return {
				kind: like ? "like" : "regex",
				...matching,
				...(no && { negated: true }),
			};
		}
		if (op === "&&" || op === "@>" || op === "<@") {
			const [column, array] =
				left.t === "column" ? [left, right] : [right, left];
			// a <@ b 即 b @> a；一组取值只能在被包含的那一边
			const contained = op === "<@" ? left : right;
			if (
				column.t !== "column" ||
				column.plus ||
				column.blank ||
				array.t !== "array" ||
				(op !== "&&" && contained !== array)
			)
				return reject(
					"一组取值这样比：列 && array[…]（含其中任一）、列 @> array[…]（全都含）",
				);
			return {
				kind: "array",
				...column.ref,
				op: op === "&&" ? "overlap" : "contains",
				values: array.values.map(String),
			};
		}
		const compared = COMPARES[op];
		return compared
			? this.compare(left, compared, right)
			: reject(`不允许的运算符：${op}`);
	}

	private compare(left: Term, op: CompareOp, right: Term): Predicate {
		if (left.t !== "column" && left.t !== "aggregate") {
			if (right.t !== "column" && right.t !== "aggregate")
				return reject("比较的两边至少有一边是目录里的列");
			return this.compare(right, FLIPPED[op], left);
		}
		if (left.t === "column" && right.t === "aggregate")
			return this.compare(right, FLIPPED[op], left);
		if (left.t === "aggregate") {
			if (right.t === "aggregate")
				return reject("两个子查询不能互相比：各自和一个固定的数比");
			if (right.t === "scale")
				return reject(
					"汇总出来的档高不能和档比：「有一期不低于某档」写成 exists",
				);
			return left.of(op, operandOf(right));
		}
		if (left.blank)
			return reject(
				"coalesce(列, '') 只和 like / ilike 一起用；没填的也要算时写成 (列 is null or 列 <> …)",
			);
		if (right.t === "scale") {
			if (left.plus) return reject("档高直接比，不要加减");
			const { value, stream, own } = right;
			if (own !== undefined && own !== (left.ref.up ?? 0))
				return reject("档高要和它自己那条流的档比");
			return {
				kind: "scale",
				...left.ref,
				op,
				value,
				...(stream !== undefined && { stream }),
			};
		}
		const value = operandOf(right);
		return {
			kind: "compare",
			...left.ref,
			op,
			value: shifted(fittedOperand(left.column, value), -left.plus),
		};
	}

	private quantified(
		body: AnyNode,
		op: string,
		frames: readonly Frame[],
	): Predicate {
		const every = body.kind === "AEXPR_OP_ALL";
		const left = this.term(body.lexpr, frames);
		const right = this.term(body.rexpr, frames);
		const equal = COMPARES[op];
		if (right.t === "column" && left.t === "const") {
			if (right.plus || right.blank)
				return reject(
					"一组取值这样比：:v = any(列)（含）、:v <> all(列)（不含）",
				);
			const op =
				!every && equal === "="
					? "overlap"
					: every && equal === "<>"
						? "excludes"
						: null;
			if (!op)
				return reject(
					"一组取值这样比：:v = any(列)（含）、:v <> all(列)（不含）",
				);
			return { kind: "array", ...right.ref, op, values: [String(left.value)] };
		}
		if (left.t !== "column" || right.t !== "array")
			return reject("any / all 的写法：列 = any(array[…]) 或 :v = any(列)");
		if ((!every && equal === "=") || (every && equal === "<>")) {
			if (left.plus || left.blank)
				return reject("any / all 的左边直接写列名，不要加减或 coalesce");
			return {
				kind: "in",
				...left.ref,
				values: right.values.map((v) => fitted(left.column, v)),
				...(every && { negated: true }),
			};
		}
		return {
			kind: every ? "and" : "or",
			items: right.values.map((value) =>
				this.binary(left, op, { t: "const", value }),
			),
		};
	}

	private exists(select: AnyNode, frames: readonly Frame[]): Predicate {
		for (const target of list(select.targetList)) {
			const value = unwrap((unwrap(target)[1] as AnyNode).val);
			if (value[0] !== "A_Const" && value[0] !== "ColumnRef")
				reject("exists 里写 select 1");
		}
		allowOnly(select, [
			"distinctClause",
			"sortClause",
			"groupClause",
			"havingClause",
		]);
		const { first, wheres, nested } = this.sources(select, frames);
		const relation = recordName(first);
		if (!select.groupClause) {
			if (select.havingClause) reject("having 要和 group by 一起写");
			return { kind: "exists", relation, where: nested(wheres) };
		}
		return this.grouped(select, first, [...frames, first], nested(wheres));
	}

	/** 「按人分组再数」就是数这个人的记录。 */
	private grouped(
		select: AnyNode,
		first: Frame,
		frames: readonly Frame[],
		where: Predicate,
	): Predicate {
		const keys = list(select.groupClause).map(unwrap);
		const byPerson =
			keys.length === 1 &&
			keys[0]?.[0] === "ColumnRef" &&
			names(keys[0][1].fields).at(-1) === "person_id";
		const [type, having] = select.havingClause
			? unwrap(select.havingClause)
			: ["", {} as AnyNode];
		if (!byPerson || type !== "A_Expr" || list(select.fromClause).length !== 1)
			return reject(
				"分组只支持 group by person_id having count(*) 和一个数比；其余写成 (select count(*) from …) >= 几",
			);
		const side = (node: unknown): Term =>
			unwrap(node)[0] === "FuncCall"
				? this.aggregated(unwrap(node)[1], first, frames, where)
				: this.term(node, frames);
		const [op = ""] = names(having.name);
		const counted = this.binary(side(having.lexpr), op, side(having.rexpr));
		// 分出组来就至少有一条记录；条数本身已经要求有记录时不重复说
		if (counted.kind === "count" && requiresOne(counted)) return counted;
		return {
			kind: "and",
			items: [{ kind: "exists", relation: recordName(first), where }, counted],
		};
	}

	private scalar(select: AnyNode, frames: readonly Frame[]): Term {
		const [target, ...more] = list(select.targetList).map(
			(t) => (unwrap(t)[1] as AnyNode).val,
		);
		if (!target || more.length > 0) return reject("子查询只能算一个值");
		const [type, body] = unwrap(target);
		const from = list(select.fromClause).map(unwrap);
		if (
			from.length === 1 &&
			from[0]?.[0] === "RangeVar" &&
			from[0][1].relname === "scale"
		) {
			allowOnly(select, []);
			return this.scaleTerm(type, body, select, from[0][1], frames);
		}
		if (type !== "FuncCall") return reject(LATEST_HINT);
		if (body.over) return refuseFunction(body);
		allowOnly(select, []);
		const { first, wheres, nested } = this.sources(select, frames);
		if (wheres.length > 1)
			return reject(
				"数数的子查询只能 from 一个关系：另一个关系的要求写成里面的 exists",
			);
		return this.aggregated(body, first, [...frames, first], nested(wheres));
	}

	private aggregated(
		body: AnyNode,
		first: Frame,
		frames: readonly Frame[],
		where: Predicate,
	): Term {
		const name = names(body.funcname).at(-1)?.toLowerCase() ?? "";
		const fn = AGGREGATES.find((a) => a === name);
		if (body.over || (name !== "count" && !fn)) return refuseFunction(body);
		if (body.agg_order || body.func_variadic)
			return reject(`${name} 里只写一列`);
		const [arg, ...rest] = list(body.args);
		if (rest.length > 0) return reject(`${name} 里只写一列`);
		const conditions = body.agg_filter
			? [where, this.condition(body.agg_filter, frames)]
			: [where];
		const isKey =
			arg !== undefined &&
			unwrap(arg)[0] === "ColumnRef" &&
			names(unwrap(arg)[1].fields).at(-1) === "person_id";
		const constantArg = arg !== undefined && unwrap(arg)[0] === "A_Const";
		const relation = recordName(first);
		const all = () => canonical({ kind: "and", items: conditions });
		if (name === "count" && (!arg || constantArg || isKey)) {
			if (isKey && body.agg_distinct)
				return reject("每个人只有自己，不用 count(distinct person_id)");
			const counted = all();
			return {
				t: "aggregate",
				of: (op, value) => ({
					kind: "count",
					relation,
					op,
					value: countOf(value),
					where: counted,
				}),
			};
		}
		const column = this.term(arg, frames);
		if (
			column.t !== "column" ||
			column.plus ||
			column.blank ||
			column.ref.up ||
			column.ref.hit
		)
			return reject(`${name} 里写这个子查询自己的一列`);
		const { col } = column.ref;
		if (fn) {
			if (body.agg_distinct) return reject(`${name} 里不写 distinct`);
			const kept = all();
			return {
				t: "aggregate",
				of: (op, value) => ({
					kind: "aggregate",
					fn,
					col,
					relation,
					op,
					value:
						fn === "sum" || fn === "avg"
							? value
							: fittedOperand(column.column, value),
					where: kept,
				}),
			};
		}
		if (!body.agg_distinct)
			conditions.push({ kind: "null", col, isNull: false });
		const counted = all();
		return {
			t: "aggregate",
			of: (op, value) => ({
				kind: "count",
				relation,
				op,
				value: countOf(value),
				...(body.agg_distinct === true && { distinct: col }),
				where: counted,
			}),
		};
	}

	private scaleTerm(
		type: string,
		body: AnyNode,
		select: AnyNode,
		from: AnyNode,
		frames: readonly Frame[],
	): Term {
		const frame = this.relationFrame(from);
		const inner = [...frames, frame];
		if (type !== "ColumnRef" || names(body.fields).at(-1) !== "rank")
			return reject(
				"从 scale 只取一档的 rank：select s.rank from scale s where …",
			);
		let value: string | undefined;
		let stream: string | undefined;
		let own: number | undefined;
		for (const node of conjuncts(select.whereClause)) {
			const p = this.condition(node, inner);
			if (p.kind !== "compare" || p.op !== "=") return reject(SCALE_SHAPE);
			// 「s.stream = r.stream」两边都叫 stream，哪边是 scale 的都行
			const outer =
				typeof p.value === "object" && "ref" in p.value ? p.value.ref : null;
			if (p.col === "value" && !p.up && typeof p.value === "string")
				value = p.value;
			else if (p.col === "stream" && !p.up && typeof p.value === "string")
				stream = p.value;
			else if (
				p.col === "stream" &&
				outer?.col === "stream" &&
				Boolean(p.up) !== Boolean(outer.up)
			)
				own = (p.up ?? 0) + (outer.up ?? 0) - 1;
			else return reject(SCALE_SHAPE);
		}
		if (value === undefined || (own === undefined) === (stream === undefined))
			return reject(SCALE_SHAPE);
		return { t: "scale", value, stream, own };
	}

	private relationFrame(body: AnyNode): Frame {
		const name = String(body.relname);
		if (body.schemaname !== undefined)
			reject(
				`关系名不带 schema：写 ${name}，不写 ${String(body.schemaname)}.${name}`,
			);
		if (name === HIT.name)
			reject("hit 只能经别名 h 读，不能在子查询里另外 from 它");
		const relation = relationIn(this.relations, name);
		const declared = body.alias as AnyNode | undefined;
		if (list(declared?.colnames).length > 0)
			reject(
				`别名只换关系名，不改列名：写 from ${name} x，不写 from ${name} x(…)`,
			);
		return { alias: String(declared?.aliasname ?? name), relation };
	}

	private fromItem(node: unknown, joined: Frame[], conditions: unknown[]) {
		const [type, body] = unwrap(node);
		if (type === "RangeVar") {
			joined.push(this.relationFrame(body));
			return;
		}
		if (type !== "JoinExpr")
			reject(
				"FROM 里只能写目录里的关系；要先算再比，把算的那一步写成标量子查询或 exists",
			);
		if (body.isNatural || body.usingClause)
			reject("连接条件写成 on …，不用 natural 或 using");
		if (body.alias) reject("连接不带别名：列用各自关系的别名读，例如 r.value");
		if (body.jointype !== "JOIN_INNER")
			reject("只用普通的 join；「没有…」写成 not exists");
		this.fromItem(body.larg, joined, conditions);
		this.fromItem(body.rarg, joined, conditions);
		conditions.push(...conjuncts(body.quals));
	}

	/**
	 * 子查询里连接的几个关系改成一层套一层的 exists：后一个套在前一个里面，
	 * 每个条件放在它提到的最里面那一层。人员编号、流程编号的等值条件只表示关联，由树自动补上。
	 */
	private sources(select: AnyNode, frames: readonly Frame[]) {
		const waiting: Frame[] = [];
		const conditions: unknown[] = [];
		for (const item of list(select.fromClause))
			this.fromItem(item, waiting, conditions);
		conditions.push(...conjuncts(select.whereClause));
		if (waiting.length === 0) reject("子查询要写 from 目录里的关系");
		const visible = [...frames, ...waiting];
		const known = visible.map((f) => f.alias);
		if (waiting.length > 1 && conditions.some(hasBareColumn))
			reject("连接几个关系时，每一列都带上别名");
		if (new Set(known).size < known.length)
			reject("子查询里的别名不能和外面的重名");

		const links: Link[] = [];
		const rest: unknown[] = [];
		for (const node of conditions) {
			const link = linkOf(node, visible);
			if (link) links.push(link);
			else rest.push(node);
		}
		const placed = [...frames];
		const tied = (one: Frame, to: Frame, by: Link["by"]) =>
			links.some(
				(l) =>
					l.by === by &&
					((l.a === one.alias && l.b === to.alias) ||
						(l.b === one.alias && l.a === to.alias)),
			);
		while (waiting.length > 0) {
			const parent = placed.at(-1) as Frame;
			const pair = (f: Frame) =>
				isProcessPair(parent.relation.name, f.relation.name);
			const next =
				waiting.find((f) => tied(f, parent, "process")) ??
				waiting.find((f) => placed.some((to) => tied(f, to, "person")));
			if (!next)
				return reject(
					`子查询里的 ${waiting[0]?.relation.name} 没有和外层关联：加上 ${waiting[0]?.alias}.person_id = 外层别名.person_id`,
				);
			if (pair(next) !== tied(next, parent, "process"))
				return reject(
					"面试和它的轮次用 ir.process_id = iv.id 关联，并且轮次直接写在这次面试的子查询里",
				);
			waiting.splice(waiting.indexOf(next), 1);
			placed.push(next);
		}

		const layers = placed.slice(frames.length);
		const wheres: Predicate[][] = layers.map(() => []);
		for (const node of rest) {
			const deepest = Math.max(
				frames.length,
				...aliasesIn(node).map((alias) =>
					placed.findIndex((f) => f.alias === alias),
				),
			);
			wheres[deepest - frames.length]?.push(
				this.condition(node, placed.slice(0, deepest + 1)),
			);
		}
		const nested = (levels: Predicate[][]): Predicate =>
			levels.reduceRight<Predicate>(
				(inner, own, i) => ({
					kind: "and",
					items:
						i === levels.length - 1
							? own
							: [
									...own,
									{
										kind: "exists",
										relation: recordName(layers[i + 1] as Frame),
										where: inner,
									},
								],
				}),
				TRUE,
			);
		return { first: layers[0] as Frame, wheres, nested };
	}
}

const MATCHES_BLANK = /^%*$/;

/** coalesce(列, '') like：没填的当空文本比。只要空文本对不上这个写法，就等于「没填，或者不含」，或它的反面。 */
function blankAsText(
	matching: Omit<PredicateOf<"like">, "kind" | "negated" | "includeNull">,
	negated: boolean,
): Predicate {
	if (MATCHES_BLANK.test(matching.pattern))
		return reject(
			`coalesce(列, '') 和「${matching.pattern}」比不出内容：要求填过写 列 is not null，要求没填写 列 is null`,
		);
	const without: Predicate = {
		kind: "like",
		...matching,
		negated: true,
		includeNull: true,
	};
	return negated ? without : { kind: "not", item: without };
}

const SCALE_SHAPE =
	"查一档的高低写成 (select s.rank from scale s where s.stream = 流 and s.value = 档)";

type Link = { by: "person" | "process"; a: string; b: string };

function linkOf(node: unknown, visible: readonly Frame[]): Link | null {
	const [type, body] = unwrap(node);
	if (type !== "A_Expr" || body.kind !== "AEXPR_OP") return null;
	const side = (one: unknown) => {
		if (!one || unwrap(one)[0] !== "ColumnRef") return null;
		const parts = unwrap(one)[1].fields;
		const [alias, name] = list(parts).length === 2 ? names(parts) : ["", ""];
		return alias && name ? { alias, name } : null;
	};
	const [a, b] = [side(body.lexpr), side(body.rexpr)];
	const keyed = [a, b].filter((s) => s?.name === "person_id").length;
	if (keyed === 1 || (keyed === 2 && names(body.name)[0] !== "="))
		reject(KEY_ONLY);
	if (!a || !b || names(body.name)[0] !== "=") return null;
	// 命中 h 与经历 e 是同一个人
	const row = (alias: string) =>
		visible.find((f) => f.alias === alias || f.hit === alias);
	const [left, right] = [row(a.alias), row(b.alias)];
	if (!left || !right) return null;
	const link = { a: left.alias, b: right.alias };
	if (keyed === 2) return { by: "person", ...link };
	return isProcessPair(left.relation.name, right.relation.name) &&
		[a.name, b.name].toSorted().join() === "id,process_id"
		? { by: "process", ...link }
		: null;
}

function requiresOne({ op, value }: PredicateOf<"count">): boolean {
	if (op === ">") return value >= 0;
	return (op === ">=" || op === "=") && value >= 1;
}

function recordName(frame: Frame) {
	const name = RECORD_NAMES.find((r) => r === frame.relation.name);
	return name ?? reject(`${frame.relation.name} 只用来查一档的高低`);
}

function conjuncts(node: unknown): unknown[] {
	if (!node) return [];
	const [type, body] = unwrap(node);
	return type === "BoolExpr" && body.boolop === "AND_EXPR"
		? list(body.args).flatMap(conjuncts)
		: [node];
}

function hasBareColumn(node: unknown): boolean {
	if (Array.isArray(node)) return node.some(hasBareColumn);
	if (!node || typeof node !== "object") return false;
	return Object.entries(node).some(([key, value]) =>
		key === "ColumnRef"
			? list((value as AnyNode).fields).length < 2
			: hasBareColumn(value),
	);
}

function aliasesIn(node: unknown): string[] {
	if (Array.isArray(node)) return node.flatMap(aliasesIn);
	if (!node || typeof node !== "object") return [];
	return Object.entries(node).flatMap(([key, value]) => {
		if (key !== "ColumnRef") return aliasesIn(value);
		const fields = list((value as AnyNode).fields);
		const first = (fields[0] as { String?: { sval?: string } })?.String?.sval;
		return fields.length === 2 && first ? [first] : [];
	});
}

const ALWAYS_ALLOWED = [
	"targetList",
	"fromClause",
	"whereClause",
	"limitOption",
	"op",
];

function allowOnly(select: AnyNode, extra: readonly string[]) {
	if (select.op !== "SETOP_NONE") reject("子查询里不允许 UNION 这类集合运算");
	const odd = Object.keys(select).find(
		(key) => !ALWAYS_ALLOWED.includes(key) && !extra.includes(key),
	);
	if (!odd) return;
	reject(
		odd === "limitCount" || odd === "sortClause"
			? LATEST_HINT
			: `子查询里不允许 ${odd}`,
	);
}

function refuseFunction(body: AnyNode): never {
	const parts = names(body.funcname);
	const name = parts.at(-1)?.toLowerCase() ?? "";
	if (body.over) reject("不允许窗口函数");
	for (const arg of list(body.args)) {
		const [type, inner] = unwrap(arg);
		if (type === "FuncCall") refuseFunction(inner);
	}
	if (name === "count" || AGGREGATES.some((a) => a === name))
		reject(
			`${name} 要写在子查询里：(select ${name}(…) from … where …) 和一个数比`,
		);
	const hint = Object.hasOwn(FUNCTION_HINTS, name)
		? FUNCTION_HINTS[name]
		: null;
	return reject(
		hint ? `不支持 ${name}：${hint}` : `不允许的函数：${parts.join(".")}`,
	);
}

function constant(body: AnyNode): Scalar {
	if (body.isnull) return reject("空值写 is null 或 is not null");
	if ("sval" in body) return String((body.sval as AnyNode).sval ?? "");
	if ("ival" in body) return Number((body.ival as AnyNode).ival ?? 0);
	if ("fval" in body) return Number((body.fval as AnyNode).fval);
	return reject("这里不能写 true、false 这类值");
}

function whole(value: number): number {
	return Number.isInteger(value) ? value : reject(`${value} 要写成整数`);
}

function countOf(value: Operand): number {
	return typeof value === "object"
		? reject("条数只能和固定的数比")
		: whole(numberOf(value));
}

function operandOf(term: Term): Operand {
	switch (term.t) {
		case "const":
			return term.value;
		case "today":
			return { today: term.today, unit: term.unit };
		case "column":
			if (term.blank)
				return reject("coalesce(列, '') 只和 like / ilike 一起用");
			return { ref: term.ref, ...(term.plus && { plus: term.plus }) };
		default:
			return reject("这两边不能这样比");
	}
}

/** 参数可以把数字写成文字；整数列按数字比。 */
function fitted(column: Column, value: Scalar): Scalar {
	return column.type === "int" ? numberOf(value) : value;
}

function fittedOperand(column: Column, value: Operand): Operand {
	return typeof value === "object" ? value : fitted(column, value);
}

/** 左边的列加减过几天，就把这几天挪到右边。 */
function shifted(value: Operand, by: number): Operand {
	if (!by) return value;
	if (typeof value === "number") return value + by;
	if (typeof value === "object" && "ref" in value)
		return { ref: value.ref, plus: (value.plus ?? 0) + by };
	if (typeof value === "object" && (value.unit === "day" || value.today === 0))
		return { today: value.today + by, unit: "day" };
	return reject("加减天数写在日期那一边");
}

let loaded: Promise<void> | null = null;

/** SQL 解析器是 WASM，用 whereToPredicate 之前先等它装好。 */
export function parserReady(): Promise<void> {
	loaded ??= loadModule().catch((error) => {
		loaded = null;
		throw error;
	});
	return loaded;
}

type Piece = { text: string } | { param: string };

/**
 * 模型写的 where 与 params 在这里变成判断树：先按目录白名单逐项翻译，再核对列与类型。
 * 之后的保存、执行与说明都只认这棵树，不再解析 SQL。
 */
export async function parseWhereToPredicate(
	...input: Parameters<typeof whereToPredicate>
): Promise<ParsedWhere> {
	await parserReady();
	return whereToPredicate(...input);
}

/** 按 SQL 写的一条条件换成保存用的条件；写不成时说明怎么改。 */
export async function conditionFromWhere(
	{ where, params = {}, ...head }: WhereDraft,
	modules?: ModuleSet,
): Promise<
	{ ok: true; condition: DraftCondition } | Extract<ParsedWhere, { ok: false }>
> {
	const parsed = await parseWhereToPredicate(
		where,
		params,
		scopeOf(head),
		modules,
	);
	return parsed.ok
		? { ok: true, condition: { ...head, predicate: parsed.predicate } }
		: parsed;
}

export function whereToPredicate(
	where: string,
	params: Params,
	scope: PredicateScope,
	modules: ModuleSet = enabledModules(),
): ParsedWhere {
	try {
		const predicate = lowered(where, params, scope, modules);
		const compiled = compilePredicate(predicate, scope, modules);
		if (!compiled.ok) return compiled;
		const admitted = predicateSchema.safeParse(predicate);
		return admitted.success
			? { ok: true, predicate: admitted.data }
			: { ok: false, problem: "这条条件太复杂，拆成几条" };
	} catch (error) {
		if (error instanceof PredicateRejected)
			return { ok: false, ...error.fault };
		if (error instanceof Error && error.name === "SqlError")
			return { ok: false, problem: `SQL 写错了：${error.message}` };
		throw error;
	}
}

function lowered(
	where: string,
	params: Params,
	scope: PredicateScope,
	modules: ModuleSet,
): Predicate {
	const { clause, bindings } = parseWhere(where, params);
	const relations = activeCatalog(modules);
	const person = scope.from === "person";
	const base: Frame = {
		alias: person ? "p" : "e",
		relation: relationIn(relations, scope.from),
		...(scope.from === "experience" && scope.seeks && { hit: "h" }),
	};
	const unavailable: Record<string, string> = person
		? {
				e: "人的条件里没有 e；要看经历写子查询 from experience",
				h: "人的条件里没有 h：做过什么写成一条带 seek 的经历条件",
			}
		: {
				h: "这条没有 seek，不能引用 h",
				p: "经历条件里没有 p；人的要求另写一条人的条件",
			};
	return canonical(
		new Lowering(relations, bindings, unavailable).condition(clause, [base]),
	);
}

function parseWhere(where: string, params: Params) {
	if (!where.trim()) reject("where 是空的；不限就写 true");
	if (where.length > WHERE_MAX) reject(`where 超过 ${WHERE_MAX} 字`);
	for (const [name, value] of Object.entries(params)) {
		if (!/^[a-z_][a-z0-9_]*$/i.test(name)) reject(`参数名 ${name} 不合法`);
		if (
			typeof value === "number"
				? !Number.isFinite(value)
				: typeof value !== "string"
		)
			reject(`参数 ${name} 只能是字符串或数字`);
		if (typeof value === "string" && value.length > PARAM_TEXT_MAX)
			reject(`参数 ${name} 超过 ${PARAM_TEXT_MAX} 字`);
	}

	const tokens = scanSync(where).tokens.filter(
		(t) => t.tokenName !== "SQL_COMMENT" && t.tokenName !== "C_COMMENT",
	);
	const pieces: Piece[] = [];
	let depth = 0;
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i] as ScanToken;
		if (t.tokenName === "PARAM") reject("参数写成 :name，不写 $1");
		if (t.text === ";") reject("只能写一个表达式，不能有分号");
		if (t.text === "(") depth++;
		if (t.text === ")" && --depth < 0) reject("括号没有配对");
		const next = tokens[i + 1];
		if (
			t.text === ":" &&
			next &&
			next.start === t.end &&
			/^[a-z_][a-z0-9_]*$/i.test(next.text)
		) {
			if (!Object.hasOwn(params, next.text))
				reject(`:${next.text} 不在 params 里`);
			pieces.push({ param: next.text });
			i++;
			continue;
		}
		pieces.push({ text: t.text });
	}
	if (depth !== 0) reject("括号没有配对");
	const used = new Set(pieces.flatMap((p) => ("param" in p ? [p.param] : [])));
	for (const name of Object.keys(params))
		if (!used.has(name)) reject(`params 里的 ${name} 没有用到`);

	const order = [...used];
	const text = pieces
		.map((p) => ("param" in p ? `$${order.indexOf(p.param) + 1}` : p.text))
		.join(" ");
	const parsed = parseSync(`select 1 where ${text}`);
	const [stmt, ...rest] = parsed.stmts ?? [];
	if (!stmt || rest.length > 0) reject("只能写一个表达式");
	const [type, body] = unwrap(stmt.stmt);
	if (type !== "SelectStmt") reject("只能写一个表达式");
	const keys = Object.keys(body).filter(
		(k) => k !== "targetList" && k !== "limitOption" && k !== "op",
	);
	if (
		keys.length !== 1 ||
		keys[0] !== "whereClause" ||
		body.op !== "SETOP_NONE"
	)
		reject("只能写一个表达式");
	return {
		clause: body.whereClause,
		bindings: order.map((name) => params[name] as Scalar),
	};
}

/** 结束后回滚 savepoint 以还原只读角色、超时与 search_path，不影响外层事务。 */
export async function restricted<T>(
	store: DbExecutor,
	run: () => Promise<T>,
): Promise<T> {
	await ensureSchemaReady();
	const schema = catalogSchema();
	await store.execute(sql.raw("savepoint sandbox"));
	try {
		await store.execute(sql.raw(`set local role ${QUERY_ROLE}`));
		await store.execute(sql.raw("set local transaction_read_only = on"));
		await store.execute(
			sql.raw(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`),
		);
		await store.execute(sql.raw(`set local work_mem = '${WORK_MEM}'`));
		// 显式将 pg_temp 置末，避免 PostgreSQL 隐式优先搜索临时 schema。
		await store.execute(sql.raw(`set local search_path = ${schema}, pg_temp`));
		return await run();
	} finally {
		await store.execute(sql.raw("rollback to savepoint sandbox"));
		await store.execute(sql.raw("release savepoint sandbox"));
	}
}

/** 写条件的人改一改就能好的错误类别：不支持的写法、子查询多行、取值异常、语法与引用、写得过于复杂。 */
const STATEMENT_FAULT = /^(0A|21|22|42|54)[0-9A-Z]{3}$/;

/** 条件本身的问题才说给写条件的一方；连接、资源与内部故障返回 null 由调用方抛出。取值异常的原文会带出行数据，只给代码。 */
export function sandboxProblem(error: unknown): string | null {
	const cause = (error as { cause?: unknown }).cause ?? error;
	const pg = cause as { code?: unknown; message?: unknown };
	if (typeof pg.code !== "string") return null;
	if (pg.code === "57014")
		return `执行出错（${pg.code}）：超时了，写得简单一些`;
	if (!STATEMENT_FAULT.test(pg.code)) return null;
	if (pg.code.startsWith("22"))
		return `执行出错（${pg.code}）：取值和类型对不上，或者算出来越界了；检查比较两边的类型和参数`;
	return `执行出错（${pg.code}）：${String(pg.message).split("\n")[0]}`;
}
