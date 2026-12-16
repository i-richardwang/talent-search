import { z } from "zod";
import { MAX_TAG_LEN, tag } from "#/kernel/term";

export const PLACEMENT_SCHEMA = z.object({
	why: z.string(),
	kind: z.string(),
	target: z.string(),
});

// 每个待判词取向量最相近的 8 个参考词，不设相似度阈值，由判定方决定是否匹配。
const NEAR = 8;

/** reviewedAt 为 null 表示待判或已退回；aliasSentBack 表示别名已退回待重判，保留旧检索映射但不再作为同义合并锚点。 */
export type Decision = {
	canonical: string;
	aliasSentBack: boolean;
	parent: string | null;
	excluded: boolean;
	reviewedAt: Date | null;
};
export type Table = Map<string, Decision>;

export type Verdict =
	| { kind: "same"; as: string }
	| { kind: "under"; parent: string }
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

export function nearest(
	pool: string[],
	vectors: number[][],
): (word: string, vector: number[]) => string[] {
	const unit = (vector: number[]) => {
		const norm = Math.hypot(...vector) || 1;
		return Float32Array.from(vector, (value) => value / norm);
	};
	const candidates = vectors.map(unit);
	return (word, vector) => {
		const anchor = unit(vector);
		const best: { at: number; score: number }[] = [];
		for (let at = 0; at < candidates.length; at++) {
			if (pool[at] === word) continue;
			const score = similarity(anchor, candidates[at] as Float32Array);
			if (best.length === NEAR && score <= (best[NEAR - 1]?.score ?? 0))
				continue;
			const slot = best.findIndex((one) => score > one.score);
			best.splice(slot === -1 ? best.length : slot, 0, { at, score });
			if (best.length > NEAR) best.pop();
		}
		return best.map((one) => pool[one.at] as string);
	};
}

// 4 路展开累加消除数据依赖，提升大词表全量点积吞吐。
function similarity(a: Float32Array, b: Float32Array): number {
	const even = a.length - (a.length % 4);
	let s0 = 0;
	let s1 = 0;
	let s2 = 0;
	let s3 = 0;
	for (let i = 0; i < even; i += 4) {
		s0 += (a[i] as number) * (b[i] as number);
		s1 += (a[i + 1] as number) * (b[i + 1] as number);
		s2 += (a[i + 2] as number) * (b[i + 2] as number);
		s3 += (a[i + 3] as number) * (b[i + 3] as number);
	}
	for (let i = even; i < a.length; i++)
		s0 += (a[i] as number) * (b[i] as number);
	return s0 + s1 + s2 + s3;
}

/** 原样命中参考词时不做全半角规范化，避免丢失简历原词身份。 */
export function conform(
	raw: unknown,
	word: string,
	near: string[],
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
		return near.includes(target) || [...target].length <= MAX_TAG_LEN
			? { kind: "under", parent: target }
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

	const named = verdict.kind === "under" ? standard(verdict.parent) : null;
	decide(word, word, null);
	const parent = above(word, named);
	if (parent !== null && !table.has(parent)) decide(parent, parent, null);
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
