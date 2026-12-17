import "@tanstack/react-start/server-only";
import { DIMENSIONS } from "#/kernel/dimensions";
import type { QueryCondition } from "#/kernel/search/query";
import { db } from "#/platform/db";
import { CATALOG, type CatalogRelation, HIT } from "#/platform/db/catalog";
import { whereTree } from "#/platform/db/sandbox";
import { ORDINAL_STREAM, recordStream } from "#/platform/db/schema";
import { queryOfSpec } from "./compile";
import type { Turn } from "./turn-store";

export type Piece = { tag: string } | { word: string };

export type Row =
	| { kind: "fact"; field: string; value: Piece[] }
	| { kind: "unclear" }
	| { kind: "nested"; head: string; options: Option[] };

export type Option = { lead: string | null; rows: Row[] };

type Work = { criterion: string } | { written: Piece[] };

export type ConditionExplained = {
	work: Work | null;
	options: Option[];
	months: number | null;
};

export type ThreadTurn = Turn & {
	explained: Record<string, ConditionExplained>;
};

type StreamNames = ReadonlyMap<string, string>;

/** 析取范式展开上限，超出后保留为嵌套「或」行以避免组合爆炸。 */
const OPTIONS_MAX = 6;

const UNIT: Record<string, string> = {
	experience: "段",
	education: "段",
	touch: "条",
	rating: "期",
	status: "段",
	interview: "次",
	interview_round: "轮",
};

const LEAD_COLUMN = { relation: "experience", column: "kind" };

const RELATIONS = new Map<string, CatalogRelation>(
	[...CATALOG, HIT].map((r) => [r.name, r]),
);

type AnyNode = Record<string, unknown>;
type Value = string | number | boolean;

type Ctx = {
	scopes: Map<string, CatalogRelation>[];
	params: Readonly<Record<string, Value>>;
	order: readonly string[];
	streams: StreamNames;
};

type Col = { rel: CatalogRelation; name: string };

type Fact = { t: "fact"; field: string; value: Piece[]; lead?: string };

type Expr =
	| Fact
	| { t: "unclear" }
	| { t: "and" | "or"; items: Expr[] }
	| { t: "nested"; head: string; inner: Expr | null }
	/** 关系间的等值关联条件，仅用于连接，不向用户展示 */
	| { t: "skip" };

const UNCLEAR: Expr = { t: "unclear" };
const SKIP: Expr = { t: "skip" };

const tag = (v: Value): Piece => ({ tag: String(v) });
const word = (w: string): Piece => ({ word: w });

function unwrap(node: unknown): [string, AnyNode] {
	const entries = Object.entries((node ?? {}) as AnyNode);
	const [entry] = entries;
	return entry ? [entry[0], (entry[1] ?? {}) as AnyNode] : ["", {}];
}

function names(list: unknown): string[] {
	return (Array.isArray(list) ? list : []).map(
		(n) => (n as { String?: { sval?: string } }).String?.sval ?? "",
	);
}

function columnOf(node: unknown, ctx: Ctx): Col | null {
	const [type, body] = unwrap(node);
	if (type !== "ColumnRef") return null;
	const parts = names(body.fields);
	const name = parts.at(-1) ?? "";
	if (parts.length === 2) {
		for (let i = ctx.scopes.length - 1; i >= 0; i--) {
			const rel = ctx.scopes[i]?.get(parts[0] ?? "");
			if (rel) return Object.hasOwn(rel.columns, name) ? { rel, name } : null;
		}
		return null;
	}
	const inner = [...(ctx.scopes.at(-1)?.values() ?? [])];
	const rel = inner.find((r) => Object.hasOwn(r.columns, name));
	return rel ? { rel, name } : null;
}

const declOf = (c: Col) => c.rel.columns[c.name];
/** 优先采用筛选维度名称，保持条件说明与顶部筛选栏术语一致。 */
function labelOf(c: Col): string {
	const decl = declOf(c);
	if (!decl) return c.name;
	return decl.dimension ? DIMENSIONS[decl.dimension].label : decl.label;
}
const isLead = (c: Col) =>
	c.rel.name === LEAD_COLUMN.relation && c.name === LEAD_COLUMN.column;

function ordinalOf(c: Col): Col | null {
	for (const [name, decl] of Object.entries(c.rel.columns))
		if (decl.values === "ordinal" && decl.rank === c.name)
			return { rel: c.rel, name };
	return null;
}

function constOf(node: unknown, ctx: Ctx): Value | null {
	const [type, body] = unwrap(node);
	if (type === "A_Const") {
		if (body.isnull) return null;
		if ("sval" in body) return String((body.sval as AnyNode).sval ?? "");
		if ("ival" in body) return Number((body.ival as AnyNode).ival ?? 0);
		if ("fval" in body) return Number((body.fval as AnyNode).fval);
		if ("boolval" in body) return Boolean((body.boolval as AnyNode).boolval);
		return null;
	}
	if (type === "ParamRef") {
		const name = ctx.order[Number(body.number) - 1];
		return name === undefined ? null : (ctx.params[name] ?? null);
	}
	if (type === "TypeCast") return constOf(body.arg, ctx);
	return null;
}

function valueName(v: Value, col: Col | null, ctx: Ctx): string {
	if (typeof v === "string" && col) {
		const says = declOf(col)?.says?.[v];
		if (says) return says;
		if (col.name === "stream") return ctx.streams.get(v) ?? v;
	}
	return String(v);
}

const INTERVAL_UNITS: [RegExp, string][] = [
	[/^(years?|y)$/, "年"],
	[/^(mons?|months?)$/, "个月"],
	[/^(weeks?|w)$/, "周"],
	[/^(days?|d)$/, "天"],
];

function intervalText(text: string): string | null {
	const m = /^\s*(\d+)\s*([a-z]+)\s*$/i.exec(text);
	if (!m) return null;
	const unit = INTERVAL_UNITS.find(([re]) =>
		re.test(m[2]?.toLowerCase() ?? ""),
	);
	return unit ? `${m[1]} ${unit[1]}` : null;
}

function termOf(node: unknown, ctx: Ctx, col: Col | null): Piece[] | null {
	const [type, body] = unwrap(node);
	if (type === "SQLValueFunction") return [word("今天")];
	if (type === "TypeCast") {
		const target = names((body.typeName as AnyNode)?.names).at(-1);
		const v = constOf(body.arg, ctx);
		if (target === "interval" && typeof v === "string") {
			const text = intervalText(v);
			return text ? [word(text)] : null;
		}
		return v === null
			? termOf(body.arg, ctx, col)
			: [tag(valueName(v, col, ctx))];
	}
	if (type === "A_Expr" && body.kind === "AEXPR_OP") {
		const op = names(body.name)[0];
		const left = termOf(body.lexpr, ctx, null);
		const right = termOf(body.rexpr, ctx, null);
		const first = left?.length === 1 ? left[0] : undefined;
		const today =
			first !== undefined && "word" in first && first.word === "今天";
		const amount =
			right?.length === 1 && right[0] && "word" in right[0]
				? right[0].word
				: null;
		if (today && amount && (op === "-" || op === "+"))
			return [word(`${amount}${op === "-" ? "前" : "后"}`)];
		return null;
	}
	if (type === "A_ArrayExpr") {
		const items = (Array.isArray(body.elements) ? body.elements : []).map((e) =>
			constOf(e, ctx),
		);
		if (items.some((i) => i === null)) return null;
		return either((items as Value[]).map((v) => tag(valueName(v, col, ctx))));
	}
	const v = constOf(node, ctx);
	return v === null ? null : [tag(valueName(v, col, ctx))];
}

function either(pieces: Piece[]): Piece[] {
	return pieces.flatMap((p, i) => (i === 0 ? [p] : [word("/"), p]));
}

function likeOf(pattern: string, negated: boolean): Piece[] {
	const inner = pattern.replace(/^%+/, "").replace(/%+$/, "");
	const no = negated ? "不" : "";
	if (/[%_\\]/.test(inner)) return [word(`${no}符合`), tag(pattern)];
	const start = pattern.startsWith("%");
	const end = pattern.endsWith("%");
	if (start && end) return [word(`${no}含`), tag(inner)];
	if (end) return [word(`${no}以`), tag(inner), word("开头")];
	if (start) return [word(`${no}以`), tag(inner), word("结尾")];
	return negated ? [word("不是"), tag(inner)] : [tag(inner)];
}

const FLIP: Record<string, string> = {
	"<": ">",
	">": "<",
	"<=": ">=",
	">=": "<=",
};

const AMOUNT: Record<string, string> = {
	">=": "至少",
	">": "多于",
	"<=": "至多",
	"<": "少于",
};
const DATE: Record<string, string> = {
	">=": "不早于",
	">": "晚于",
	"<=": "不晚于",
	"<": "早于",
};

function fact(col: Col, value: Piece[]): Expr {
	if (isLead(col) && value.length === 1 && value[0] && "tag" in value[0])
		return { t: "fact", field: labelOf(col), value, lead: value[0].tag };
	return { t: "fact", field: labelOf(col), value };
}

function compare(col: Col, op: string, value: Piece[]): Expr {
	if (op === "=") return fact(col, value);
	if (op === "<>" || op === "!=") return fact(col, [word("不是"), ...value]);
	const w = (declOf(col)?.type === "date" ? DATE : AMOUNT)[op];
	return w ? fact(col, [word(w), ...value]) : UNCLEAR;
}

function scaleValue(node: unknown, ctx: Ctx): string | null {
	const [type, body] = unwrap(node);
	if (type !== "SubLink" || body.subLinkType !== "EXPR_SUBLINK") return null;
	const select = unwrap(body.subselect)[1];
	const from = Array.isArray(select.fromClause) ? select.fromClause : [];
	const [rv, rvBody] = unwrap(from[0]);
	if (from.length !== 1 || rv !== "RangeVar" || rvBody.relname !== "scale")
		return null;
	let found: string | null = null;
	const visit = (n: unknown) => {
		const [t, b] = unwrap(n);
		if (t === "BoolExpr" && b.boolop === "AND_EXPR")
			for (const a of b.args as unknown[]) visit(a);
		if (t === "A_Expr" && b.kind === "AEXPR_OP" && names(b.name)[0] === "=") {
			for (const [colSide, valSide] of [
				[b.lexpr, b.rexpr],
				[b.rexpr, b.lexpr],
			]) {
				const c = unwrap(colSide);
				if (c[0] !== "ColumnRef" || names(c[1].fields).at(-1) !== "value")
					continue;
				const v = constOf(valSide, ctx);
				if (v !== null) found = String(v);
			}
		}
	};
	visit(select.whereClause);
	return found;
}

function subquery(
	select: AnyNode,
	ctx: Ctx,
): { rel: CatalogRelation; stream: string | null; inner: Expr | null } | null {
	const from = Array.isArray(select.fromClause) ? select.fromClause : [];
	const [type, body] = unwrap(from[0]);
	if (from.length !== 1 || type !== "RangeVar") return null;
	const rel = RELATIONS.get(String(body.relname));
	if (!rel) return null;
	const alias =
		((body.alias as AnyNode | undefined)?.aliasname as string | undefined) ??
		rel.name;
	const inner: Ctx = {
		...ctx,
		scopes: [...ctx.scopes, new Map([[alias, rel]])],
	};
	let stream: string | null = null;
	const items: Expr[] = [];
	for (const p of conjuncts(select.whereClause)) {
		const [t, b] = unwrap(p);
		if (t === "A_Expr" && b.kind === "AEXPR_OP" && names(b.name)[0] === "=") {
			const col = columnOf(b.lexpr, inner);
			const v = constOf(b.rexpr, inner);
			if (col?.name === "stream" && col.rel === rel && typeof v === "string") {
				stream = ctx.streams.get(v) ?? v;
				continue;
			}
		}
		items.push(translate(p, inner));
	}
	const all = and(items);
	return { rel, stream, inner: all.t === "skip" ? null : all };
}

function conjuncts(node: unknown): unknown[] {
	if (!node) return [];
	const [t, b] = unwrap(node);
	return t === "BoolExpr" && b.boolop === "AND_EXPR"
		? (b.args as unknown[]).flatMap(conjuncts)
		: [node];
}

function countHead(
	op: string,
	n: number,
	rel: CatalogRelation,
	stream: string | null,
): string | null {
	const unit = UNIT[rel.name] ?? "条";
	const what = stream ?? rel.label;
	if ((op === "=" && n === 0) || (op === "<" && n === 1))
		return `没有一${unit}${what}这样`;
	const w = op === "=" ? "恰好" : AMOUNT[op];
	return w ? `${w} ${n} ${unit}${what}这样` : null;
}

function likeComparison(
	left: unknown,
	right: unknown,
	op: string,
	ctx: Ctx,
): Expr {
	const [kind, expr] = unwrap(left);
	const args = expr.args;
	const blankFallback =
		kind === "CoalesceExpr" &&
		Array.isArray(args) &&
		args.length === 2 &&
		constOf(args[1], ctx) === "";
	const col = columnOf(blankFallback ? args[0] : left, ctx);
	const pattern = constOf(right, ctx);
	if (!col || typeof pattern !== "string") return UNCLEAR;
	const pieces = likeOf(pattern, op.startsWith("!"));
	if (blankFallback) pieces.push(word("（空值按空文本匹配）"));
	return fact(col, pieces);
}

function comparison(body: AnyNode, ctx: Ctx): Expr {
	let op = names(body.name)[0] ?? "";
	let left = body.lexpr;
	let right = body.rexpr;
	const lc = columnOf(left, ctx);
	const rc = columnOf(right, ctx);
	if (op === "=" && lc && rc) return SKIP;

	for (const [subSide, numSide, o] of [
		[left, right, op],
		[right, left, FLIP[op] ?? op],
	] as const) {
		const [t, b] = unwrap(subSide);
		if (t !== "SubLink" || b.subLinkType !== "EXPR_SUBLINK") continue;
		const select = unwrap(b.subselect)[1];
		const target = unwrap(
			(unwrap((select.targetList as unknown[])?.[0])[1] as AnyNode).val,
		);
		if (
			target[0] !== "FuncCall" ||
			names(target[1].funcname).at(-1) !== "count"
		)
			continue;
		const n = constOf(numSide, ctx);
		const sub = subquery(select, ctx);
		if (!sub || typeof n !== "number") return UNCLEAR;
		const head = countHead(o, n, sub.rel, sub.stream);
		return head ? { t: "nested", head, inner: sub.inner } : UNCLEAR;
	}

	if (["~~*", "~~", "!~~*", "!~~"].includes(op))
		return likeComparison(left, right, op, ctx);
	if (!lc && rc) {
		[left, right] = [right, left];
		op = FLIP[op] ?? op;
	}
	const col = columnOf(left, ctx);
	if (!col) return UNCLEAR;

	const ordinal = ordinalOf(col);
	const band = scaleValue(right, ctx);
	if (ordinal && band) {
		const w: Record<string, Piece[]> = {
			">=": [tag(band), word("及以上")],
			">": [word("高于"), tag(band)],
			"<=": [tag(band), word("及以下")],
			"<": [word("低于"), tag(band)],
			"=": [tag(band)],
		};
		const pieces = w[op];
		return pieces ? fact(ordinal, pieces) : UNCLEAR;
	}

	if (op === "~" || op === "~*" || op === "!~" || op === "!~*") {
		const v = constOf(right, ctx);
		return typeof v === "string"
			? fact(col, [word(op.startsWith("!") ? "不符合" : "符合"), tag(v)])
			: UNCLEAR;
	}
	if (op === "&&" || op === "@>") {
		const v = termOf(right, ctx, col);
		return v
			? fact(col, [word(op === "&&" ? "含其中任一" : "全都含"), ...v])
			: UNCLEAR;
	}
	const value = termOf(right, ctx, col);
	return value ? compare(col, op, value) : UNCLEAR;
}

function anyAll(body: AnyNode, ctx: Ctx, all: boolean): Expr {
	const op = names(body.name)[0] ?? "";
	const arrayCol = columnOf(body.rexpr, ctx);
	if (arrayCol && declOf(arrayCol)?.type === "text[]") {
		const v = termOf(body.lexpr, ctx, arrayCol);
		if (!v) return UNCLEAR;
		if (op === "=" && !all) return fact(arrayCol, v);
		if ((op === "<>" || op === "!=") && all)
			return fact(arrayCol, [word("不含"), ...v]);
		return UNCLEAR;
	}
	const col = columnOf(body.lexpr, ctx);
	if (!col || all) return UNCLEAR;
	const [t, b] = unwrap(body.rexpr);
	const elements =
		t === "A_ArrayExpr" && Array.isArray(b.elements) ? b.elements : null;
	const values = elements?.map((e) => constOf(e, ctx));
	if (!values || values.some((v) => typeof v !== "string")) return UNCLEAR;
	if (op === "~~*" || op === "~~")
		return or((values as string[]).map((v) => fact(col, likeOf(v, false))));
	if (op === "=")
		return fact(
			col,
			either((values as string[]).map((v) => tag(valueName(v, col, ctx)))),
		);
	return UNCLEAR;
}

function translate(node: unknown, ctx: Ctx): Expr {
	const [type, body] = unwrap(node);
	switch (type) {
		case "BoolExpr": {
			const args = (Array.isArray(body.args) ? body.args : []) as unknown[];
			if (body.boolop === "NOT_EXPR") {
				const inner = translate(args[0], ctx);
				return inner.t === "skip"
					? SKIP
					: { t: "nested", head: "并非下面这样", inner };
			}
			const items = args.map((a) => translate(a, ctx));
			return body.boolop === "OR_EXPR" ? or(items) : and(items);
		}
		case "A_Expr": {
			switch (body.kind) {
				case "AEXPR_OP":
				case "AEXPR_LIKE":
				case "AEXPR_ILIKE":
					return comparison(body, ctx);
				case "AEXPR_OP_ANY":
					return anyAll(body, ctx, false);
				case "AEXPR_OP_ALL":
					return anyAll(body, ctx, true);
				case "AEXPR_IN": {
					const col = columnOf(body.lexpr, ctx);
					const items = (unwrap(body.rexpr)[1].items ?? []) as unknown[];
					const values = items.map((i) => constOf(i, ctx));
					if (!col || values.some((v) => v === null)) return UNCLEAR;
					const tags = either(
						(values as Value[]).map((v) => tag(valueName(v, col, ctx))),
					);
					return names(body.name)[0] === "="
						? fact(col, tags)
						: fact(col, [word("不是"), ...tags]);
				}
				case "AEXPR_BETWEEN":
				case "AEXPR_NOT_BETWEEN": {
					const col = columnOf(body.lexpr, ctx);
					const [lo, hi] = (unwrap(body.rexpr)[1].items ?? []) as unknown[];
					const a = termOf(lo, ctx, col);
					const b = termOf(hi, ctx, col);
					if (!col || !a || !b) return UNCLEAR;
					const no = body.kind === "AEXPR_NOT_BETWEEN" ? "不" : "";
					return fact(col, [
						word(`${no}在`),
						...a,
						word("到"),
						...b,
						word("之间"),
					]);
				}
				default:
					return UNCLEAR;
			}
		}
		case "NullTest": {
			const col = columnOf(body.arg, ctx);
			if (!col) return UNCLEAR;
			return fact(col, [
				word(body.nulltesttype === "IS_NULL" ? "为空" : "不为空"),
			]);
		}
		case "SubLink": {
			if (body.subLinkType !== "EXISTS_SUBLINK") return UNCLEAR;
			const sub = subquery(unwrap(body.subselect)[1], ctx);
			if (!sub) return UNCLEAR;
			const what = sub.stream ?? sub.rel.label;
			return {
				t: "nested",
				head: `有一${UNIT[sub.rel.name] ?? "条"}${what}这样`,
				inner: sub.inner,
			};
		}
		case "A_Const":
			return constOf(node, ctx) === true ? SKIP : UNCLEAR;
		default:
			return UNCLEAR;
	}
}

function and(items: Expr[]): Expr {
	const flat = items
		.flatMap((i) => (i.t === "and" ? i.items : [i]))
		.filter((i) => i.t !== "skip");
	if (flat.length === 0) return SKIP;
	return flat.length === 1 ? (flat[0] as Expr) : { t: "and", items: flat };
}

/** 仅可合并无否定前缀的等值/包含取值，避免否定谓词在 OR 下合并出错。 */
function mergeable(value: Piece[]): { lead: string | null } | null {
	const [first, ...rest] = value;
	const lead = first && "word" in first ? first.word : null;
	const tags = lead === null ? value : rest;
	if (lead?.startsWith("不")) return null;
	const ok =
		tags.length > 0 &&
		tags.every((p, i) =>
			i % 2 === 0 ? "tag" in p : "word" in p && p.word === "/",
		);
	return ok ? { lead } : null;
}

function or(items: Expr[]): Expr {
	const flat = items.flatMap((i) => (i.t === "or" ? i.items : [i]));
	if (flat.some((i) => i.t === "skip")) return SKIP;
	const merged: Expr[] = [];
	for (const item of flat) {
		if (item.t !== "fact") {
			merged.push(item);
			continue;
		}
		const shape = !item.lead && mergeable(item.value);
		const into =
			shape &&
			merged.find(
				(m): m is Fact =>
					m.t === "fact" &&
					!m.lead &&
					m.field === item.field &&
					mergeable(m.value)?.lead === shape.lead,
			);
		if (into)
			into.value = [
				...into.value,
				word("/"),
				...item.value.filter((p) => "tag" in p),
			];
		else merged.push({ ...item, value: [...item.value] });
	}
	return merged.length === 1 ? (merged[0] as Expr) : { t: "or", items: merged };
}

function options(e: Expr): Option[] {
	switch (e.t) {
		case "skip":
			return [];
		case "or": {
			const all = e.items.flatMap(options);
			return all.length <= OPTIONS_MAX ? all : [optionOf([nestedOr(e)])];
		}
		case "and": {
			let acc: Option[] = [optionOf([])];
			for (const item of e.items) {
				const next = options(item);
				if (next.length === 0) continue;
				acc =
					acc.length * next.length > OPTIONS_MAX
						? acc.map((a) => ({ ...a, rows: [...a.rows, nestedOr(item)] }))
						: acc.flatMap((a) =>
								next.map((n) => ({
									lead: n.lead ?? a.lead,
									rows: [...a.rows, ...n.rows],
								})),
							);
			}
			return acc;
		}
		case "fact":
			return [
				e.lead
					? { lead: e.lead, rows: [] }
					: {
							lead: null,
							rows: [{ kind: "fact", field: e.field, value: e.value }],
						},
			];
		case "unclear":
			return [optionOf([{ kind: "unclear" }])];
		case "nested":
			return [
				optionOf([
					{
						kind: "nested",
						head: e.head,
						options: e.inner ? options(e.inner) : [],
					},
				]),
			];
	}
}

function optionOf(rows: Row[]): Option {
	return { lead: null, rows };
}

function nestedOr(e: Expr): Row {
	const inner = e.t === "or" ? e.items.flatMap(options) : options(e);
	return { kind: "nested", head: "符合下面任一种", options: inner };
}

export async function explainCondition(
	c: QueryCondition,
	streams: StreamNames,
): Promise<ConditionExplained> {
	const tree = await whereTree(c.where, c.params ?? {});
	const base = new Map<string, CatalogRelation>();
	if (c.from === "person")
		base.set("p", RELATIONS.get("person") as CatalogRelation);
	else {
		base.set("e", RELATIONS.get("experience") as CatalogRelation);
		base.set("h", HIT);
	}
	const expr = tree
		? translate(tree.clause, {
				scopes: [base],
				params: c.params ?? {},
				order: tree.order,
				streams,
			})
		: UNCLEAR;
	const criterion = c.seek?.criterion?.trim();
	return {
		work: c.seek
			? criterion
				? { criterion }
				: { written: either(c.seek.patterns.map(tag)) }
			: null,
		options: options(expr).filter((o) => o.lead !== null || o.rows.length > 0),
		months: c.minMonths ?? null,
	};
}

async function streamNames(): Promise<StreamNames> {
	const rows = await db
		.select({ stream: recordStream.stream, label: recordStream.label })
		.from(recordStream);
	return new Map([
		[ORDINAL_STREAM.level, DIMENSIONS.level.label],
		[ORDINAL_STREAM.education, DIMENSIONS.education.label],
		...rows.map((r) => [r.stream, r.label] as const),
	]);
}

export async function explainThread(thread: Turn[]): Promise<ThreadTurn[]> {
	const streams = await streamNames();
	return Promise.all(
		thread.map(async (turn) => ({
			...turn,
			explained: Object.fromEntries(
				await Promise.all(
					(turn.spec ? queryOfSpec(turn.spec).conditions : []).map(
						async (c) => [c.id, await explainCondition(c, streams)] as const,
					),
				),
			),
		})),
	);
}
