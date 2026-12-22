import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import {
	ALL_MODULES,
	type ModuleId,
	type ModuleSet,
	moduleClosedMessage,
} from "#/kernel/modules";
import {
	type CatalogRelation,
	columnOf,
	HIT,
	relationNamed,
} from "#/kernel/search/catalog";
import { ORDINAL_RANK_COLUMN, ORDINAL_STREAM } from "#/kernel/search/ordinal";
import {
	isRef,
	isToday,
	type Operand,
	type Predicate,
	type PredicateOf,
	type Ref,
	type Scalar,
	type Today,
} from "#/kernel/search/predicate";
import type { QueryCondition, WhereText } from "#/kernel/search/query";
import { enabledModules } from "#/platform/runtime/deployment";
import { activeCatalog } from "./catalog";

export type PredicateScope =
	| { from: "experience"; seeks: boolean }
	| { from: "person" };

export function scopeOf({
	from,
	seek,
}: Pick<QueryCondition, "from" | "seek">): PredicateScope {
	return from === "person" ? { from } : { from, seeks: seek !== undefined };
}

/** disabledModule：条件引用了当前部署未启用模块的数据，历史条件据此提示停用而不是报错。 */
export type PredicateFault = { problem: string; disabledModule?: ModuleId };

export class PredicateRejected extends Error {
	constructor(
		message: string,
		readonly disabledModule?: ModuleId,
	) {
		super(message);
	}

	get fault(): PredicateFault {
		return {
			problem: this.message,
			...(this.disabledModule && { disabledModule: this.disabledModule }),
		};
	}
}

export function reject(message: string, disabledModule?: ModuleId): never {
	throw new PredicateRejected(message, disabledModule);
}

type Relations = ReadonlyMap<string, CatalogRelation>;
export type Column = CatalogRelation["columns"][string];

export function relationIn(relations: Relations, name: string) {
	const relation = relations.get(name);
	if (relation) return relation;
	const hidden = relationNamed(name)?.module;
	return reject(
		hidden
			? `${moduleClosedMessage(hidden)}，目录里没有 ${name}`
			: `目录里没有 ${name}`,
		hidden,
	);
}

export function columnIn(relation: CatalogRelation, name: string): Column {
	const column = Object.hasOwn(relation.columns, name)
		? relation.columns[name]
		: undefined;
	if (column) return column;
	const hidden = columnOf(relation.name, name)?.module;
	const missing = `${relation.name} 没有 ${name} 这一列`;
	return reject(
		hidden ? `${moduleClosedMessage(hidden)}，${missing}` : missing,
		hidden,
	);
}

export const KEY_ONLY =
	"person_id 只作关联键：只能在子查询里和外层的 person_id 比相等";
const KEYS = new Set(["person_id", "process_id"]);

type Value = { value: Scalar; type: "text" | "number" | "date" };
type Part = string | Value | Part[];

type Frame = {
	alias: string;
	relation: CatalogRelation;
	hit: boolean;
	stream?: string;
};

const ALIAS: Readonly<Record<string, string>> = {
	person: "pp",
	experience: "x",
	education: "ed",
	rating: "r",
	status: "st",
	touch: "t",
	interview: "iv",
	interview_round: "ir",
};

function joined(parts: readonly Part[], separator: string): Part[] {
	return parts.flatMap((part, i) => (i === 0 ? [part] : [separator, part]));
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(text: string): boolean {
	if (!ISO_DATE.test(text)) return false;
	const day = new Date(`${text}T00:00:00Z`);
	return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

const text = (value: string): Value => ({ value, type: "text" });
const number = (value: number): Value => ({ value, type: "number" });

const TODAY_UNIT = { month: "months", year: "years" } as const;

function todayPart({ today, unit }: Today): string {
	if (today === 0) return "current_date";
	const sign = today < 0 ? "-" : "+";
	const amount = Math.abs(today);
	return unit === "day"
		? `(current_date ${sign} ${amount})`
		: `(current_date ${sign} interval '${amount} ${TODAY_UNIT[unit]}')`;
}

/** 执行用的 SQL 与给模型看的 SQL 出自同一处渲染；渲染的同时核对关系、列与类型。 */
class Renderer {
	constructor(private readonly relations: Relations) {}

	root(p: Predicate, scope: PredicateScope): Part {
		const relation = relationIn(this.relations, scope.from);
		const frame: Frame = {
			alias: scope.from === "person" ? "p" : "e",
			relation,
			hit: scope.from === "experience" && scope.seeks,
		};
		return this.render(p, [frame]);
	}

	private render(p: Predicate, frames: readonly Frame[]): Part {
		if ("includeNull" in p && p.includeNull) {
			const { includeNull: _, ...filled } = p;
			return [
				`(${this.column(p, frames).name} is null or `,
				this.render(filled, frames),
				")",
			];
		}
		switch (p.kind) {
			case "true":
				return "true";
			case "and":
			case "or":
				return [
					"(",
					joined(
						p.items.map((i) => this.render(i, frames)),
						` ${p.kind} `,
					),
					")",
				];
			case "not":
				if (p.item.kind === "true") reject("这条条件恒不成立");
				return ["not (", this.render(p.item, frames), ")"];
			case "compare":
				return this.compare(p, frames);
			case "in": {
				const { name, column } = this.column(p, frames);
				return [
					name,
					p.negated ? " not in (" : " in (",
					joined(
						p.values.map((v) => this.literal(column, v)),
						", ",
					),
					")",
				];
			}
			case "like":
				return [
					this.textColumn(p, frames, "like"),
					p.negated ? " not" : "",
					p.caseInsensitive ? " ilike " : " like ",
					text(p.pattern),
				];
			case "regex":
				return [
					this.textColumn(p, frames, "正则"),
					` ${p.negated ? "!" : ""}~${p.caseInsensitive ? "*" : ""} `,
					text(p.pattern),
				];
			case "null":
				return `${this.column(p, frames).name} is ${p.isNull ? "" : "not "}null`;
			case "array": {
				const { name, column } = this.column(p, frames);
				if (column.type !== "text[]")
					reject(`${name} 不是一组取值，用 = 或 in 比`);
				const [only] = p.values;
				if (p.values.length === 1 && only !== undefined) {
					const has: Part = [text(only), ` = any(${name})`];
					return p.op === "excludes" ? ["not (", has, ")"] : has;
				}
				const list: Part = [
					"array[",
					joined(p.values.map(text), ", "),
					"]::text[]",
				];
				return p.op === "excludes"
					? ["not (", name, " && ", list, ")"]
					: [name, p.op === "overlap" ? " && " : " @> ", list];
			}
			case "scale":
				return this.scale(p, frames);
			case "exists":
				return [
					p.negated ? "not exists (" : "exists (",
					this.records(p, frames, () => "1"),
					")",
				];
			case "count":
				return [
					"(",
					this.records(p, frames, (inner) =>
						p.distinct === undefined
							? "count(*)"
							: `count(distinct ${this.column({ col: p.distinct }, inner).name})`,
					),
					`) ${p.op} `,
					number(p.value),
				];
			case "aggregate":
				return this.aggregate(p, frames);
		}
	}

	private column(ref: Ref, frames: readonly Frame[]) {
		const frame = frames[frames.length - 1 - (ref.up ?? 0)];
		if (!frame) reject(`${ref.col} 指的那一层不存在`);
		if (KEYS.has(ref.col)) reject(KEY_ONLY);
		if (ref.hit) {
			if (!frame.hit) reject("这条没有 seek，不能引用 h");
			return { name: `h.${ref.col}`, column: columnIn(HIT, ref.col), frame };
		}
		return {
			name: `${frame.alias}.${ref.col}`,
			column: columnIn(frame.relation, ref.col),
			frame,
		};
	}

	private textColumn(ref: Ref, frames: readonly Frame[], what: string) {
		const { name, column } = this.column(ref, frames);
		if (column.type !== "text") reject(`${name} 不是文字，不能用 ${what}`);
		return name;
	}

	private literal(column: Column, value: Scalar): Value {
		switch (column.type) {
			case "int":
				if (typeof value !== "number")
					reject(`${column.label}是数字，不能和「${value}」比`);
				return number(value);
			case "date":
				if (typeof value !== "string" || !isDate(value))
					reject(
						`${column.label}是日期：写成 '2024-01-31' 这样的日期，或 current_date 减去天数、月数、年数`,
					);
				return { value, type: "date" };
			case "text":
				if (typeof value !== "string")
					reject(`${column.label}是文字，不能和数字 ${value} 比`);
				return text(value);
			default:
				return reject(
					`${column.label}是一组取值：写 :v = any(列) 或 列 && array[…]`,
				);
		}
	}

	private operand(
		column: Column,
		value: Operand,
		frames: readonly Frame[],
	): Part {
		if (isToday(value)) {
			if (column.type !== "date") reject(`${column.label}不是日期`);
			return todayPart(value);
		}
		if (!isRef(value)) return this.literal(column, value);
		const other = this.column(value.ref, frames);
		if (other.column.type !== column.type)
			reject(`${column.label}和${other.column.label}类型不同，不能比`);
		if (!value.plus) return other.name;
		if (column.type !== "int" && column.type !== "date")
			reject(`${other.name} 不能加减`);
		return `(${other.name} ${value.plus < 0 ? "-" : "+"} ${Math.abs(value.plus)})`;
	}

	private compare(p: PredicateOf<"compare">, frames: readonly Frame[]): Part {
		const { name, column } = this.column(p, frames);
		if (column.type === "text" && p.op !== "=" && p.op !== "<>")
			reject(
				column.values === "ordinal"
					? `${name} 不能直接比高低：用 ${column.rank} 和 scale 里的 rank 比`
					: `${name} 是文字，不能比大小`,
			);
		return [name, ` ${p.op} `, this.operand(column, p.value, frames)];
	}

	private scale(p: PredicateOf<"scale">, frames: readonly Frame[]): Part {
		const { name, frame } = this.column(p, frames);
		if (p.hit || !isRank(frame.relation, p.col))
			reject(`${name} 不是档高，不能和 scale 里的档比`);
		let stream: Part;
		if (Object.hasOwn(frame.relation.columns, "stream")) {
			const own = p.stream ?? frame.stream;
			if (p.stream !== undefined && frame.stream && p.stream !== frame.stream)
				reject(
					`${name} 要和同一条流的档比：scale 的 stream 写 ${frame.stream}`,
				);
			stream = own === undefined ? `${frame.alias}.stream` : text(own);
		} else {
			const own = streamOfRank(p.col);
			if (p.stream !== undefined && p.stream !== own)
				reject(`${name} 要和 scale 里 stream = '${own}' 的档比`);
			stream = text(own);
		}
		return [
			`${name} ${p.op} (select s.rank from scale s where s.stream = `,
			stream,
			" and s.value = ",
			text(p.value),
			")",
		];
	}

	private aggregate(
		p: PredicateOf<"aggregate">,
		frames: readonly Frame[],
	): Part {
		const relation = relationIn(this.relations, p.relation);
		const column = columnIn(relation, p.col);
		const summed = p.fn === "sum" || p.fn === "avg";
		if (column.type !== "int" && (summed || column.type !== "date"))
			reject(`${p.relation}.${p.col} 不能用 ${p.fn}`);
		return [
			"(",
			this.records(
				p,
				frames,
				(inner) => `${p.fn}(${this.column({ col: p.col }, inner).name})`,
			),
			`) ${p.op} `,
			this.operand(column, p.value, frames),
		];
	}

	private records(
		p: PredicateOf<"exists" | "count" | "aggregate">,
		frames: readonly Frame[],
		select: (inner: readonly Frame[]) => string,
	): Part {
		const relation = relationIn(this.relations, p.relation);
		const parent = frames.at(-1) as Frame;
		const base = ALIAS[relation.name] ?? "x";
		const used = new Set(frames.map((f) => f.alias));
		let alias = base;
		for (let n = 2; used.has(alias); n++) alias = `${base}${n}`;
		const inner = [
			...frames,
			{
				alias,
				relation,
				hit: false,
				...(p.stream !== undefined && { stream: p.stream }),
			},
		];
		const conditions: Part[] = [linkOf(parent, alias, relation)];
		if (p.stream !== undefined)
			conditions.push([
				`${this.column({ col: "stream" }, inner).name} = `,
				text(p.stream),
			]);
		if (p.where.kind !== "true") conditions.push(this.render(p.where, inner));
		return [
			`select ${select(inner)} from ${relation.name} ${alias} where `,
			joined(conditions, " and "),
		];
	}
}

export function isProcessPair(outer: string, inner: string): boolean {
	return (
		(outer === "interview" && inner === "interview_round") ||
		(outer === "interview_round" && inner === "interview")
	);
}

/** 面试与它的轮次按流程关联，其余都按同一个人。 */
function linkOf(parent: Frame, alias: string, relation: CatalogRelation) {
	if (isProcessPair(parent.relation.name, relation.name))
		return relation.name === "interview_round"
			? `${alias}.process_id = ${parent.alias}.id`
			: `${alias}.id = ${parent.alias}.process_id`;
	return `${alias}.person_id = ${parent.alias}.person_id`;
}

function isRank(relation: CatalogRelation, name: string): boolean {
	return Object.values(relation.columns).some(
		(c) => c.values === "ordinal" && c.rank === name,
	);
}

function streamOfRank(column: string): string {
	return column === ORDINAL_RANK_COLUMN.level
		? ORDINAL_STREAM.level
		: ORDINAL_STREAM.education;
}

function flat(part: Part): (string | Value)[] {
	return Array.isArray(part) ? part.flatMap(flat) : [part];
}

const INT4_MAX = 2_147_483_647;

/** 整数按整数绑定：一律当 numeric 时，整数列的比较用不上索引。 */
function numericType(value: number): "int" | "bigint" | "numeric" {
	if (!Number.isSafeInteger(value)) return "numeric";
	return value >= -INT4_MAX - 1 && value <= INT4_MAX ? "int" : "bigint";
}

function bound({ value, type }: Value): SQL {
	if (typeof value === "number")
		return sql`${sql.param(value)}::${sql.raw(numericType(value))}`;
	return type === "date"
		? sql`${sql.param(value)}::date`
		: sql`${sql.param(value)}`;
}

/** 投影一：在 talent_query 下对目录视图执行的参数化 SQL。取值一律绑定，不拼进文本。 */
export function compilePredicate(
	p: Predicate,
	scope: PredicateScope,
	modules: ModuleSet = enabledModules(),
): { ok: true; sql: SQL } | ({ ok: false } & PredicateFault) {
	try {
		const parts = flat(new Renderer(activeCatalog(modules)).root(p, scope));
		return {
			ok: true,
			sql: sql.join(
				parts.map((part) =>
					typeof part === "string" ? sql.raw(part) : bound(part),
				),
			),
		};
	} catch (error) {
		if (error instanceof PredicateRejected)
			return { ok: false, ...error.fault };
		throw error;
	}
}

/** 同一棵树写成模型平时写的 where 与 params：它照抄回来，解析后仍是同一棵树。 */
export function predicateText(p: Predicate, scope: PredicateScope): WhereText {
	const names = new Map<string, string>();
	const parts = flat(new Renderer(activeCatalog(ALL_MODULES)).root(p, scope));
	const where = parts
		.map((part) => {
			if (typeof part === "string") return part;
			if (typeof part.value === "number") return String(part.value);
			const name = names.get(part.value) ?? `v${names.size + 1}`;
			names.set(part.value, name);
			return `:${name}`;
		})
		.join("");
	const wrapped =
		p.kind === "and" ||
		p.kind === "or" ||
		("includeNull" in p && p.includeNull);
	const bare = wrapped ? where.slice(1, -1) : where;
	return {
		where: bare,
		...(names.size > 0 && {
			params: Object.fromEntries(
				[...names].map(([value, name]) => [name, value]),
			),
		}),
	};
}
