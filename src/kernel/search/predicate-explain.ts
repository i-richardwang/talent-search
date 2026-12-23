import { DIMENSIONS } from "../dimensions";
import { CATALOG, type CatalogRelation, HIT } from "./catalog";
import type { ConditionExplained, Option, Piece, Row } from "./explain";
import {
	type CompareOp,
	canonical,
	isNegative,
	isRef,
	isToday,
	type Operand,
	type Predicate,
	type PredicateOf,
	predicateKey,
	type Ref,
	type Scalar,
} from "./predicate";
import { effectivePredicate, type QueryCondition } from "./query";

/** 记录流的编号对应的叫法。 */
export type StreamNames = ReadonlyMap<string, string>;

/** 析取范式展开上限，超出后保留为嵌套「或」行以避免组合爆炸。 */
const OPTIONS_MAX = 6;

type Frame = { relation: CatalogRelation; stream?: string };

type Fact = { t: "fact"; field: string; value: Piece[]; lead?: string };

type Expr =
	| Fact
	| { t: "and" | "or"; items: Expr[] }
	| { t: "nested"; head: string; inner: Expr | null }
	/** 恒真，不用说。 */
	| { t: "skip" };

const SKIP: Expr = { t: "skip" };

const tag = (v: Scalar): Piece => ({ tag: String(v) });
const word = (w: string): Piece => ({ word: w });

const AMOUNT: Record<CompareOp, string> = {
	"=": "",
	"<>": "不是",
	">=": "至少",
	">": "多于",
	"<=": "至多",
	"<": "少于",
};
const DATE: Record<CompareOp, string> = {
	"=": "",
	"<>": "不是",
	">=": "不早于",
	">": "晚于",
	"<=": "不晚于",
	"<": "早于",
};

const DATE_UNIT = { day: "天", month: "个月", year: "年" } as const;

/** 优先采用筛选维度名称，保持条件说明与顶部筛选栏术语一致。 */
function labelOf(relation: CatalogRelation, name: string): string {
	const column = relation.columns[name];
	if (!column) return name;
	return column.dimension ? DIMENSIONS[column.dimension].label : column.label;
}

function either(pieces: Piece[]): Piece[] {
	return pieces.flatMap((p, i) => (i === 0 ? [p] : [word("/"), p]));
}

function likeOf(p: PredicateOf<"like">): Piece[] {
	const { pattern } = p;
	const inner = pattern.replace(/^%+/, "").replace(/(?:(?<!\\)%)+$/, "");
	const no = p.negated ? "不" : "";
	const plain = inner.replace(/\\([\\%_])/g, "$1");
	if (/(?<!\\)(?:\\\\)*[%_]/.test(inner))
		return [word(`${no}符合`), tag(pattern)];
	const start = pattern.startsWith("%");
	const end = pattern.endsWith("%");
	if (start && end) return [word(`${no}含`), tag(plain)];
	if (end) return [word(`${no}以`), tag(plain), word("开头")];
	if (start) return [word(`${no}以`), tag(plain), word("结尾")];
	return p.negated ? [word("不是"), tag(plain)] : [tag(plain)];
}

const scaleWords: Record<CompareOp, (band: Piece) => Piece[]> = {
	">=": (band) => [band, word("及以上")],
	">": (band) => [word("高于"), band],
	"<=": (band) => [band, word("及以下")],
	"<": (band) => [word("低于"), band],
	"=": (band) => [band],
	"<>": (band) => [word("不是"), band],
};

class Explainer {
	constructor(private readonly streams: StreamNames) {}

	expr(p: Predicate, frames: readonly Frame[]): Expr {
		switch (p.kind) {
			case "true":
				return SKIP;
			case "and":
				return and(
					ranged(
						p.items,
						(r) => this.range(r, frames),
						(i) => this.expr(i, frames),
					),
				);
			case "or":
				return or(p.items.map((i) => this.expr(i, frames)));
			case "not": {
				const { item } = p;
				if (isNegative(item)) return this.expr(opposite(item), frames);
				return {
					t: "nested",
					head: this.undecided(item, frames)
						? "并非下面这样（缺资料判断不了的不算）"
						: "并非下面这样",
					inner: this.expr(item, frames),
				};
			}
			case "compare":
				return this.judged(p, frames, this.compared(p, frames));
			case "in": {
				const tags = either(p.values.map((v) => this.value(p, frames, v)));
				return this.judged(
					p,
					frames,
					p.negated ? [word("不是"), ...tags] : tags,
				);
			}
			case "like":
				return this.judged(p, frames, likeOf(p));
			case "regex":
				return this.judged(p, frames, [
					word(p.negated ? "不符合" : "符合"),
					tag(p.pattern),
				]);
			case "null":
				return this.fact(p, frames, [word(p.isNull ? "为空" : "不为空")]);
			case "array": {
				const tags = either(p.values.map((v) => this.value(p, frames, v)));
				if (p.op === "excludes")
					return this.judged(p, frames, [word("不含"), ...tags]);
				if (p.op === "overlap" || p.values.length === 1)
					return this.fact(p, frames, tags);
				return this.fact(p, frames, [word("全都含"), ...tags]);
			}
			case "scale": {
				const { relation } = this.frame(p, frames);
				const ordinal =
					Object.entries(relation.columns).find(
						([, c]) => c.values === "ordinal" && c.rank === p.col,
					)?.[0] ?? p.col;
				return this.judged(p, frames, scaleWords[p.op](tag(p.value)), {
					...p,
					col: ordinal,
				});
			}
			case "exists": {
				const { what, inner, relation } = this.records(p, frames);
				return {
					t: "nested",
					head: `${p.negated ? "没有" : "有"}一${relation.unit}${what}这样`,
					inner,
				};
			}
			case "count":
				return this.counted(p, frames);
			case "aggregate": {
				const { what, inner, relation } = this.records(p, frames);
				const date = relation.columns[p.col]?.type === "date";
				const fn = {
					sum: "合计",
					avg: "平均",
					max: date ? "最晚" : "最高",
					min: date ? "最早" : "最低",
				}[p.fn];
				const amount = said(
					this.operandWords(p.op, outward(p.value), date, frames),
				);
				return {
					t: "nested",
					head: `${what}的${labelOf(relation, p.col)}${fn}${amount}${inner ? "，只算这样的" : ""}`,
					inner,
				};
			}
		}
	}

	private frame(ref: Ref, frames: readonly Frame[]): Frame {
		if (ref.hit) return { relation: HIT };
		return frames[frames.length - 1 - (ref.up ?? 0)] ?? (frames[0] as Frame);
	}

	private nullable(ref: Ref, frames: readonly Frame[]): boolean {
		return (
			this.frame(ref, frames).relation.columns[ref.col]?.nullable !== false
		);
	}

	/** 有没有哪一项没填就判断不了：判断不了的，反过来说也不算符合。 */
	private undecided(p: Predicate, frames: readonly Frame[]): boolean {
		switch (p.kind) {
			case "and":
			case "or":
				return p.items.some((i) => this.undecided(i, frames));
			case "not":
				return this.undecided(p.item, frames);
			case "true":
			case "null":
			case "exists":
			case "count":
				return false;
			case "aggregate":
				return true;
			case "compare":
				if (
					typeof p.value === "object" &&
					isRef(p.value) &&
					this.nullable(p.value.ref, frames)
				)
					return true;
				return !p.includeNull && this.nullable(p, frames);
			default:
				return !p.includeNull && this.nullable(p, frames);
		}
	}

	/** 说「不是、不含」时，这一列可能没填的，要说明没填的算不算。 */
	private judged(
		p: Predicate & Ref,
		frames: readonly Frame[],
		value: Piece[],
		shown: Ref = p,
	): Expr {
		if (!isNegative(p) || !this.nullable(p, frames))
			return this.fact(shown, frames, value);
		return this.fact(shown, frames, [
			...value,
			word(p.includeNull ? "（含未填写）" : "（须已填写）"),
		]);
	}

	private fact(ref: Ref, frames: readonly Frame[], value: Piece[]): Expr {
		const { relation } = this.frame(ref, frames);
		const field = ref.up ? this.outer(ref, frames) : labelOf(relation, ref.col);
		const [only] = value;
		const lead =
			!ref.up &&
			relation.name === "experience" &&
			ref.col === "kind" &&
			value.length === 1 &&
			only &&
			"tag" in only;
		return { t: "fact", field, value, ...(lead && { lead: only.tag }) };
	}

	private value(ref: Ref, frames: readonly Frame[], v: Scalar): Piece {
		const column = this.frame(ref, frames).relation.columns[ref.col];
		if (typeof v !== "string") return tag(v);
		if (ref.col === "stream") return tag(this.streams.get(v) ?? v);
		const says = column?.says;
		return tag(says && Object.hasOwn(says, v) ? (says[v] ?? v) : v);
	}

	private compared(
		p: PredicateOf<"compare">,
		frames: readonly Frame[],
	): Piece[] {
		if (typeof p.value !== "object") {
			const said = this.value(p, frames, p.value);
			const how = this.howOf(p, frames);
			return how ? [word(how), said] : [said];
		}
		const date = this.frame(p, frames).relation.columns[p.col]?.type === "date";
		return this.operandWords(p.op, p.value, date, frames);
	}

	private howOf(p: PredicateOf<"compare">, frames: readonly Frame[]): string {
		const type = this.frame(p, frames).relation.columns[p.col]?.type;
		return (type === "date" ? DATE : AMOUNT)[p.op];
	}

	private operandWords(
		op: CompareOp,
		value: Operand,
		date: boolean,
		frames: readonly Frame[],
	): Piece[] {
		const how = (date ? DATE : AMOUNT)[op];
		if (typeof value !== "object")
			return how ? [word(how), tag(value)] : [tag(value)];
		const what = word(this.operand(value, date, frames));
		if (how) return [word(how), what];
		return isRef(value) ? [word("等于"), what] : [what];
	}

	private operand(
		value: Exclude<Operand, Scalar>,
		date: boolean,
		frames: readonly Frame[],
	): string {
		if (isToday(value)) {
			if (value.today === 0) return "今天";
			return `${Math.abs(value.today)} ${DATE_UNIT[value.unit]}${value.today < 0 ? "前" : "后"}`;
		}
		const { ref, plus = 0 } = value;
		const other =
			ref.up !== undefined
				? this.outer(ref, frames)
				: labelOf(this.frame(ref, frames).relation, ref.col);
		if (!plus) return other;
		const amount = Math.abs(plus);
		if (date) return `${other}${plus < 0 ? "前" : "后"} ${amount} 天`;
		return `${other}${plus < 0 ? "减" : "加"} ${amount}`;
	}

	/** 外面那一层的列：最外层是这个人或这段经历，中间层是上面说的那一期、那一段。 */
	private outer(ref: Ref, frames: readonly Frame[]): string {
		const at = frames.length - 1 - (ref.up ?? 0);
		const { relation } = this.frame(ref, frames);
		const whose =
			at > 0
				? `上面那${relation.unit}`
				: relation.name === "person"
					? "本人"
					: "这段经历";
		return ref.col === "id" ? whose : `${whose}的${labelOf(relation, ref.col)}`;
	}

	private records(
		p: PredicateOf<"exists" | "count" | "aggregate">,
		frames: readonly Frame[],
	) {
		const relation: CatalogRelation = CATALOG[p.relation];
		const outside = frames.at(-1)?.stream;
		const items = p.where.kind === "and" ? p.where.items : [p.where];
		// 「和外面那条同一条流」：名字跟着外面走，不另列一行
		const same =
			p.stream === undefined && outside !== undefined
				? items.find(isSameStream)
				: undefined;
		const stream = p.stream ?? (same && outside);
		const where: Predicate = same
			? { kind: "and", items: items.filter((i) => i !== same) }
			: p.where;
		const inner = this.expr(where, [...frames, { relation, stream }]);
		return {
			relation,
			what:
				stream === undefined
					? relation.label
					: (this.streams.get(stream) ?? stream),
			inner: inner.t === "skip" ? null : inner,
		};
	}

	private counted(p: PredicateOf<"count">, frames: readonly Frame[]): Expr {
		const { what, inner, relation } = this.records(p, frames);
		const none =
			(p.op === "=" && p.value === 0) || (p.op === "<" && p.value === 1);
		const some =
			(p.op === "<>" && p.value === 0) ||
			(p.op === ">" && p.value === 0) ||
			(p.op === ">=" && p.value === 1);
		if (p.distinct === undefined && (none || some))
			return {
				t: "nested",
				head: `${none ? "没有" : "有"}一${relation.unit}${what}这样`,
				inner,
			};
		const how = p.op === "=" ? "恰好" : AMOUNT[p.op];
		return {
			t: "nested",
			head:
				p.distinct === undefined
					? `${how} ${p.value} ${relation.unit}${what}这样`
					: `${how} ${p.value} 个不同的${labelOf(relation, p.distinct)}，${inner ? `只算这样的${what}` : `算上全部${what}`}`,
			inner,
		};
	}

	private range({ low, high }: Range, frames: readonly Frame[]): Expr {
		const end = (p: PredicateOf<"compare">): Piece =>
			typeof p.value === "object"
				? word(this.operand(p.value, true, frames))
				: this.value(p, frames, p.value);
		return this.fact(low, frames, [
			word("在"),
			end(low),
			word("到"),
			end(high),
			word("之间"),
		]);
	}
}

/** 「没填，或者不是 X」反过来就是「是 X」：没填的都不算。 */
const opposite = (p: Predicate): Predicate =>
	canonical({
		kind: "not",
		item: { ...p, includeNull: undefined } as Predicate,
	});

/** 汇总值比的是外面那一行的列，说的时候要点明是哪一行。 */
const outward = (value: Operand): Operand =>
	typeof value === "object" && isRef(value)
		? { ...value, ref: { up: 0, ...value.ref } }
		: value;

const isSameStream = (p: Predicate) =>
	p.kind === "compare" &&
	p.col === "stream" &&
	!p.up &&
	p.op === "=" &&
	typeof p.value === "object" &&
	isRef(p.value) &&
	p.value.ref.col === "stream" &&
	p.value.ref.up === 1;

const said = (pieces: Piece[]) =>
	pieces.map((p) => ("tag" in p ? p.tag : p.word)).join(" ");

type Range = { low: PredicateOf<"compare">; high: PredicateOf<"compare"> };

/** 同一列既有下限又有上限时合成一行「在…到…之间」。 */
function ranged(
	items: readonly Predicate[],
	range: (r: Range) => Expr,
	single: (p: Predicate) => Expr,
): Expr[] {
	const bound = (p: Predicate, op: CompareOp): p is PredicateOf<"compare"> =>
		p.kind === "compare" &&
		p.op === op &&
		!(typeof p.value === "object" && isRef(p.value));
	const column = (p: PredicateOf<"compare">) =>
		predicateKey({ ...p, op: "=", value: 0 });
	const taken = new Set<Predicate>();
	return items.flatMap((p) => {
		if (taken.has(p)) return [];
		if (!bound(p, ">=") && !bound(p, "<=")) return [single(p)];
		const other = items.find(
			(o): o is PredicateOf<"compare"> =>
				!taken.has(o) &&
				bound(o, p.op === ">=" ? "<=" : ">=") &&
				column(o) === column(p),
		);
		if (!other) return [single(p)];
		taken.add(other);
		return [
			range(p.op === ">=" ? { low: p, high: other } : { low: other, high: p }),
		];
	});
}

function and(items: Expr[]): Expr {
	const flat = items
		.flatMap((i) => (i.t === "and" ? i.items : [i]))
		.filter((i) => i.t !== "skip");
	const [only] = flat;
	if (!only) return SKIP;
	return flat.length === 1 ? only : { t: "and", items: flat };
}

/** 仅可合并无否定前缀的等值/包含取值，避免否定谓词在 OR 下合并出错。 */
function mergeable(value: Piece[]): { lead: string | null } | null {
	const [first, ...rest] = value;
	const lead = first && "word" in first ? first.word : null;
	const tags = lead === null ? value : rest;
	if (lead !== null && lead !== "含") return null;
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
				...either(item.value.filter((p) => "tag" in p)),
			];
		else merged.push({ ...item, value: [...item.value] });
	}
	const [only] = merged;
	return merged.length === 1 && only ? only : { t: "or", items: merged };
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
					: optionOf([{ kind: "fact", field: e.field, value: e.value }]),
			];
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

/** 投影二：把一条条件说成 HR 看得懂的几行。树里的每一种节点都有说法，没有「说不清」。 */
export function explainCondition(
	c: QueryCondition,
	streams: StreamNames,
): ConditionExplained {
	const base: Frame = {
		relation: c.from === "person" ? CATALOG.person : CATALOG.experience,
	};
	const explained = new Explainer(streams).expr(effectivePredicate(c), [base]);
	const criterion = c.seek?.criterion?.trim();
	return {
		work: c.seek
			? criterion
				? { criterion }
				: { written: either(c.seek.patterns.map(tag)) }
			: null,
		options: options(explained).filter(
			(o) => o.lead !== null || o.rows.length > 0,
		),
		months: c.minMonths ?? null,
	};
}
