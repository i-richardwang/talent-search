import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";

import type { DbExecutor } from "#/db/snapshot";
import type { Seek } from "./query";

export type MatchedPhrases = { phraseIds: number[] } | { problem: string };

const MATCH_TIMEOUT = "10s";

function regexProblem(error: unknown): string | null {
	const cause = (error as { cause?: unknown }).cause ?? error;
	const pg = cause as { code?: unknown; message?: unknown };
	if (pg.code === "2201B")
		return `写不对：${String(pg.message).split("\n")[0]}`;
	if (pg.code === "57014") return "跑得太久，写得简单一些";
	return null;
}

/** 用 savepoint 隔离 statement_timeout 与正则错误，finally 回滚以还原超时设置且不中断外层事务。 */
export async function matching<T>(
	store: DbExecutor,
	run: () => Promise<T>,
	subject = "正则",
): Promise<{ value: T } | { problem: string }> {
	await store.execute(sql.raw("savepoint matching"));
	try {
		await store.execute(
			sql.raw(`set local statement_timeout = '${MATCH_TIMEOUT}'`),
		);
		return { value: await run() };
	} catch (error) {
		const problem = regexProblem(error);
		if (problem === null) throw error;
		return { problem: `${subject}${problem}` };
	} finally {
		await store.execute(sql.raw("rollback to savepoint matching"));
		await store.execute(sql.raw("release savepoint matching"));
	}
}

async function matchPhrases(
	store: DbExecutor,
	seek: Seek,
): Promise<MatchedPhrases> {
	if (seek.patterns.length === 0) return { phraseIds: [] };
	const result = await matching(store, () =>
		store.execute<{ id: number }>(sql`
			with caught as (
				select p.text from phrase p
				where p.text ~* any(${sql.param(seek.patterns)}::text[])
			),
			same as (
				select t.word from term t
				where t.canonical in (
					select g.canonical from caught c join term g on g.word = c.text)
			)
			select p.id from phrase p
			where p.text in (select text from caught)
				or p.text in (select word from same)`),
	);
	return "problem" in result
		? result
		: { phraseIds: result.value.rows.map((row) => row.id) };
}

/** 先对空串执行正则校验，确保空语料下也能发现无效正则。 */
export async function matchedPhrasesIn(
	store: DbExecutor,
	seeks: readonly Seek[],
) {
	const result: MatchedPhrases[] = [];
	for (const seek of seeks) {
		let problem: string | undefined;
		for (const pattern of seek.patterns) {
			const checked = await matching(
				store,
				() => store.execute(sql`select '' ~* ${pattern}`),
				`正则「${pattern}」`,
			);
			if ("problem" in checked) {
				problem = checked.problem;
				break;
			}
		}
		result.push(problem ? { problem } : await matchPhrases(store, seek));
	}
	return result;
}
