import { z } from "zod";
import { MAX_TAG_LEN, tag } from "#/kernel/term";

export const PLACEMENT_SCHEMA = z.object({
	why: z.string(),
	kind: z.string(),
	target: z.string(),
});

export const NEAR = 8;

function grams(word: string): Set<string> {
	const chars = [...word.normalize("NFKC").toLowerCase().replace(/\s+/g, "")];
	if (chars.length < 2) return new Set(chars);
	return new Set(chars.slice(1).map((char, i) => chars[i] + char));
}

/**
 * 字面相近的参考词：按相邻两字的片段重合度（Dice）排序。
 * 先按片段建倒排，每个词只和至少共有一个片段的词比较，词表再大也不做两两全比。
 */
export function nearest(pool: readonly string[]) {
	const sizes = pool.map((word) => grams(word).size);
	const postings = new Map<string, number[]>();
	for (const [i, word] of pool.entries())
		for (const gram of grams(word)) {
			const list = postings.get(gram);
			if (list) list.push(i);
			else postings.set(gram, [i]);
		}
	return (word: string, limit = NEAR): string[] => {
		const own = grams(word);
		const shared = new Map<number, number>();
		for (const gram of own)
			for (const i of postings.get(gram) ?? [])
				shared.set(i, (shared.get(i) ?? 0) + 1);
		return [...shared]
			.filter(([i]) => pool[i] !== word)
			.map(([i, count]) => ({
				i,
				score: (2 * count) / (own.size + (sizes[i] as number)),
			}))
			.sort((a, b) => b.score - a.score || a.i - b.i)
			.slice(0, limit)
			.map(({ i }) => pool[i] as string);
	};
}

/** 两路参考词轮流各取一个，去重后取前 limit 个。 */
export function interleave(
	first: readonly string[],
	second: readonly string[],
	limit = NEAR,
): string[] {
	const merged = new Set<string>();
	for (let i = 0; i < Math.max(first.length, second.length); i++)
		for (const word of [first[i], second[i]])
			if (word !== undefined) merged.add(word);
	return [...merged].slice(0, limit);
}

/** reviewedAt 为 null 表示待判或已退回；aliasSentBack 表示别名已退回待重判，保留旧检索映射但不再作为同义合并锚点；coined 表示该词由判定方凭空起出。 */
export type Decision = {
	canonical: string;
	aliasSentBack: boolean;
	parent: string | null;
	excluded: boolean;
	coined: boolean;
	reviewedAt: Date | null;
};
export type Table = Map<string, Decision>;

export type Verdict =
	| { kind: "same"; as: string }
	| { kind: "under"; parent: string; coined?: boolean }
	| { kind: "alone" }
	| { kind: "excluded" };

function ancestor(table: Table, word: string): string | null {
	const decision = table.get(word);
	if (!decision) return null;
	return decision.canonical === word
		? decision.parent
		: (table.get(decision.canonical)?.parent ?? null);
}

export function validate(table: Table): void {
	const broken = (
		what: string,
		bad: (word: string, decision: Decision) => boolean,
	) => {
		const words = [...table]
			.filter(([word, decision]) => bad(word, decision))
			.map(([word]) => word)
			.sort();
		if (words.length)
			throw new Error(`term 表里 ${words.join("、")} ${what}，表被改坏了`);
	};
	broken("的标准词自己又是别名", (word, decision) => {
		const target = table.get(decision.canonical);
		return (
			decision.canonical !== word &&
			target !== undefined &&
			target.canonical !== decision.canonical
		);
	});
	broken("归属于一个别名", (_, decision) => {
		const target = decision.parent ? table.get(decision.parent) : undefined;
		return target !== undefined && target.canonical !== decision.parent;
	});
	broken("对到或归属于一个不是能力的词", (word, decision) =>
		[decision.canonical, decision.parent].some(
			(target) =>
				target !== null && target !== word && table.get(target)?.excluded,
		),
	);
	for (const [word] of table) {
		const seen = new Set<string>();
		for (let at: string | null = word; at !== null; at = ancestor(table, at)) {
			if (seen.has(at))
				throw new Error(`term 表里 ${word} 的归属成环，表被改坏了`);
			seen.add(at);
		}
	}
}

/**
 * 原样命中参考词时不做全半角规范化，避免丢失简历原词身份。
 * mayName 为假时归属只能指向参考词：判定方起的上位名字没人写，再让它另起一个名字，上位词会一层层凭空长出来。
 */
export function conform(
	raw: unknown,
	word: string,
	near: string[],
	mayName = true,
): Verdict | null {
	const parsed = PLACEMENT_SCHEMA.safeParse(raw);
	if (!parsed.success) return null;
	const kind = tag(parsed.data.kind);
	const target = near.includes(parsed.data.target)
		? parsed.data.target
		: tag(parsed.data.target);
	if (kind === "自成一项") return { kind: "alone" };
	if (kind === "不是能力") return { kind: "excluded" };
	if (target === "" || target === word) return null;
	if (kind === "同一件事")
		return near.includes(target) ? { as: target, kind: "same" } : null;
	if (kind === "属于")
		return near.includes(target) ||
			(mayName && [...target].length <= MAX_TAG_LEN)
			? { kind: "under", parent: target, coined: !near.includes(target) }
			: null;
	return null;
}

export function place(
	table: Table,
	word: string,
	verdict: Verdict,
	now: Date,
): [string, Decision][] {
	const changed = new Map<string, Decision>();
	const released = new Set<string>();
	const decide = (
		one: string,
		canonical: string,
		parent: string | null,
		excluded = false,
		coined = table.get(one)?.coined ?? false,
	) => {
		const decision: Decision = {
			canonical,
			// 跟随迁移的待重判别名保留 aliasSentBack；本次直接判定的词及其同义目标清除该标记。
			aliasSentBack:
				canonical !== one &&
				one !== word &&
				!(verdict.kind === "same" && one === verdict.as) &&
				(table.get(one)?.aliasSentBack ?? false),
			excluded,
			coined,
			parent,
			reviewedAt:
				one === word
					? now
					: released.has(one)
						? null
						: (table.get(one)?.reviewedAt ?? null),
		};
		table.set(one, decision);
		changed.set(one, decision);
	};
	const move = (from: string, to: string | null) => {
		for (const [other, decision] of [...table]) {
			if (other === from || other === to) continue;
			if (decision.canonical !== from && decision.parent !== from) continue;
			if (to === null) released.add(other);
			if (decision.canonical === from) decide(other, to ?? other, null);
			else if (decision.parent === from) decide(other, other, to);
		}
	};
	const above = (head: string, parent: string | null) => {
		for (let at = parent; at !== null; at = ancestor(table, at))
			if (at === head) return null;
		return parent;
	};
	const standard = (named: string): string | null => {
		const decision = table.get(named);
		if (decision?.excluded) return null;
		return decision?.canonical ?? named;
	};

	if (verdict.kind === "excluded") {
		move(word, null);
		decide(word, word, null, true);
		return [...changed];
	}

	if (verdict.kind === "same") {
		// 待重判别名仅代表自身，不连带合并原所属词项。
		const target = table.get(verdict.as);
		const joined = target?.aliasSentBack ? verdict.as : standard(verdict.as);
		if (joined === null) return [];
		const before = table.get(word);
		const source = before?.aliasSentBack ? word : (before?.canonical ?? word);
		if (joined === source) {
			decide(word, before?.canonical ?? word, before?.parent ?? null);
			return [...changed];
		}
		const inherited = table.get(joined)?.parent ?? null;
		move(source, joined);
		decide(source, joined, null);
		decide(joined, joined, null);
		decide(
			joined,
			joined,
			above(joined, inherited === source ? null : inherited),
		);
		if (word !== joined) decide(word, joined, null);
		return [...changed];
	}

	if (verdict.kind === "alone") {
		decide(word, word, null);
		return [...changed];
	}

	// 归属指向不是能力的词、或会绕回自己时整条判定不成立：不改表、不记时间，这个词留到下一轮重判。
	const parent = standard(verdict.parent);
	if (parent === null) return [];
	for (let at: string | null = parent; at !== null; at = ancestor(table, at))
		if (at === word) return [];
	if (!table.has(parent))
		decide(parent, parent, null, false, verdict.coined ?? false);
	decide(word, word, parent);
	return [...changed];
}

export function rename(
	table: Table,
	writers: ReadonlyMap<string, number>,
): [string, Decision][] {
	const spellings = Map.groupBy(
		[...table].filter(
			([word, decision]) =>
				decision.canonical !== word && !decision.aliasSentBack,
		),
		([, decision]) => decision.canonical,
	);
	const count = (word: string) => writers.get(word) ?? 0;
	const changed = new Map<string, Decision>();
	const update = (word: string, change: Partial<Decision>) => {
		const decision = { ...(table.get(word) as Decision), ...change };
		table.set(word, decision);
		changed.set(word, decision);
	};
	for (const [head, others] of spellings) {
		const name = others.reduce(
			(best, [word]) => (count(word) > count(best) ? word : best),
			head,
		);
		if (name === head) continue;
		const parent = table.get(head)?.parent ?? null;
		for (const [word, decision] of [...table]) {
			if (decision.canonical === head) update(word, { canonical: name });
			else if (decision.parent === head) update(word, { parent: name });
		}
		update(name, { parent });
		update(head, { parent: null });
	}
	return [...changed];
}
