import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { Seek } from "#/kernel/search/query";
import { catalogExperience } from "#/platform/db/catalog-schema";
import type { DbExecutor } from "#/platform/db/snapshot";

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
	await store.execute(
		sql.raw(
			`savepoint matching; set local statement_timeout = '${MATCH_TIMEOUT}'`,
		),
	);
	try {
		return { value: await run() };
	} catch (error) {
		const problem = regexProblem(error);
		if (problem === null) throw error;
		return { problem: `${subject}${problem}` };
	} finally {
		await store.execute(
			sql.raw("rollback to savepoint matching; release savepoint matching"),
		);
	}
}

/**
 * 命中的说法：字面对得上的，加上词表里与它同义的。同义词从词表直接找，不靠库里有没有别人写过；
 * 限定人员时先取出这些人的说法再匹配，不读别人的，与不限定时在他们身上得到的结果一致。
 */
async function matchPhrases(
	store: DbExecutor,
	{ patterns }: Seek,
	personIds?: readonly string[],
): Promise<MatchedPhrases> {
	const own = personIds
		? sql`own as materialized (
				select p.id, p.text from phrase p where p.id in (
					select ep.phrase_id from ${catalogExperience()} e
					join experience_phrase ep on ep.experience_id = e.id
					where e.person_id = any(${sql.param(personIds)}::text[]))
			),`
		: sql``;
	const result = await matching(store, () =>
		store.execute<{ id: number }>(sql`
			with ${own} same as materialized (
				select t.word from term t
				where t.canonical in (
					select g.canonical from term g
					where g.word ~* any(${sql.param(patterns)}::text[]))
			)
			select p.id from ${personIds ? sql`own` : sql`phrase`} p
			where p.text ~* any(${sql.param(patterns)}::text[])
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
	personIds?: readonly string[],
) {
	const result: MatchedPhrases[] = [];
	for (const seek of seeks) {
		if (seek.patterns.length === 0) {
			result.push({ phraseIds: [] });
			continue;
		}
		const checked = await matching(store, () =>
			store.execute(
				sql`select '' ~* pattern from unnest(${sql.param(seek.patterns)}::text[]) as pattern`,
			),
		);
		if ("value" in checked) {
			result.push(await matchPhrases(store, seek, personIds));
			continue;
		}
		let problem = checked.problem;
		for (const pattern of seek.patterns) {
			const single = await matching(
				store,
				() => store.execute(sql`select '' ~* ${pattern}`),
				`正则「${pattern}」`,
			);
			if ("problem" in single) {
				problem = single.problem;
				break;
			}
		}
		result.push({ problem });
	}
	return result;
}
