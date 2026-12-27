import "@tanstack/react-start/server-only";
import { DomainError } from "#/kernel/errors";
import type { Predicate } from "#/kernel/search/predicate";
import type { DraftCondition } from "#/kernel/search/query";
import { escapeLike } from "#/kernel/sql";
import { escapeRegExp } from "#/kernel/text";

/** 搜索链只存本地词值。编号按这条链里的首次出现顺序生成，与助手对话的临时编号无关。 */
export class SearchTerms {
	private readonly tokens = new Map<string, string>();
	private readonly pattern: RegExp | null;

	constructor(readonly values: readonly string[]) {
		for (const [i, value] of values.entries()) {
			if (!value) continue;
			for (const variant of [value, escapeLike(value), escapeRegExp(value)]) {
				const key = variant.toLowerCase();
				if (!this.tokens.has(key)) this.tokens.set(key, `[[M${i + 1}]]`);
			}
		}
		this.pattern =
			this.tokens.size === 0
				? null
				: new RegExp(
						[...this.tokens.keys()]
							.sort((a, b) => b.length - a.length)
							.map(escapeRegExp)
							.join("|"),
						"giu",
					);
	}

	hide = (text: string) =>
		this.pattern
			? text.replace(
					this.pattern,
					(value) => this.tokens.get(value.toLowerCase()) ?? "***",
				)
			: text;

	redact = (text: string) =>
		this.pattern ? text.replace(this.pattern, "***") : text;

	private resolve(text: string, format: (s: string) => string = (s) => s) {
		const result = text.replace(/\[\[M([1-9]\d*)\]\]/g, (_ref, id) => {
			const value = this.values[Number(id) - 1];
			if (!value) throw new DomainError("请只用本次搜索给出的原话引用");
			return format(value);
		});
		if (/\[\[[A-Z]|\*\*\*/.test(result))
			throw new DomainError("请完整照抄原话引用");
		return result;
	}

	lookup(values: string[], kind: "name" | "regex") {
		try {
			return values.map((value) =>
				this.resolve(value, kind === "regex" ? escapeRegExp : undefined),
			);
		} catch (error) {
			if (!(error instanceof DomainError)) throw error;
			return { problem: error.message };
		}
	}

	/** 先解析并校验条件树，再按字面值绑定。原文不能写进 SQL，也不能变成通配符。 */
	private predicate(node: Predicate): Predicate {
		if ("where" in node) return { ...node, where: this.predicate(node.where) };
		if ("items" in node)
			return { ...node, items: node.items.map((item) => this.predicate(item)) };
		switch (node.kind) {
			case "not":
				return { ...node, item: this.predicate(node.item) };
			case "like":
			case "regex":
				return {
					...node,
					pattern: this.resolve(
						node.pattern,
						node.kind === "like" ? escapeLike : escapeRegExp,
					),
				};
			case "compare":
				return typeof node.value === "string"
					? { ...node, value: this.resolve(node.value) }
					: node;
			case "in":
				return {
					...node,
					values: node.values.map((value) =>
						typeof value === "string" ? this.resolve(value) : value,
					),
				};
			case "array":
				return {
					...node,
					values: node.values.map((value) => this.resolve(value)),
				};
			case "scale":
				return { ...node, value: this.resolve(node.value) };
			default:
				return node;
		}
	}

	bind(input: DraftCondition): DraftCondition {
		return {
			...input,
			label: this.resolve(input.label),
			predicate: this.predicate(input.predicate),
			...(input.seek && {
				seek: {
					patterns: input.seek.patterns.map((value) =>
						this.resolve(value, escapeRegExp),
					),
					...(input.seek.criterion && {
						criterion: this.resolve(input.seek.criterion),
					}),
				},
			}),
		};
	}

	/** 编译器接收的动态内容和它返回的说明都只含普通 JSON 数据。 */
	map<T>(input: T, restore = false): T {
		const walk = (value: unknown): unknown => {
			if (typeof value === "string")
				return restore ? this.resolve(value) : this.hide(value);
			if (Array.isArray(value)) return value.map(walk);
			if (value && typeof value === "object")
				return Object.fromEntries(
					Object.entries(value).map(([k, v]) => [k, walk(v)]),
				);
			return value;
		};
		return walk(input) as T;
	}
}
