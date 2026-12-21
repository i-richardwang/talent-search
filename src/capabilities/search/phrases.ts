import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { Seek } from "#/kernel/search/query";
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

async function matchPhrases(
	store: DbExecutor,
	seek: Seek,
): Promise<MatchedPhrases> {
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
			result.push(await matchPhrases(store, seek));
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

const DESCRIPTION_FALLBACK_MAX = 250;
const DESCRIPTION_FALLBACK_SHARE = 0.15;
const DESCRIPTION_FALLBACK_MIN = 20;

export const DESCRIPTION_ELIGIBLE = sql`e.kind = 'external' and not e.unemployed and e.description <> ''`;

// 原文匹配在 restricted() 之外执行，避免向 catalog.experience 沙箱暴露 description。
export async function descriptionMatches(
	store: DbExecutor,
	patterns: readonly string[],
): Promise<Map<string, number[]>> {
	const matches = new Map<string, number[]>();
	if (!patterns.length) return matches;
	const size = await matching(store, () =>
		store.execute<{ n: number }>(sql`
			select count(*)::int as n from (
				select 1 from experience e where ${DESCRIPTION_ELIGIBLE}
				limit ${Math.ceil(DESCRIPTION_FALLBACK_MAX / DESCRIPTION_FALLBACK_SHARE)}
			) eligible`),
	);
	if ("problem" in size) return matches;
	const total = size.value.rows[0]?.n ?? 0;
	const limit = Math.min(
		DESCRIPTION_FALLBACK_MAX,
		Math.max(
			DESCRIPTION_FALLBACK_MIN,
			Math.floor(total * DESCRIPTION_FALLBACK_SHARE),
		),
	);
	for (const pattern of new Set(patterns)) {
		const found = await matching(store, () =>
			store.execute<{ id: number }>(sql`
				select e.id from experience e
				where ${DESCRIPTION_ELIGIBLE} and e.description ~* ${pattern}
				limit ${limit + 1}`),
		);
		if ("value" in found && found.value.rows.length <= limit)
			matches.set(
				pattern,
				found.value.rows.map(({ id }) => id),
			);
	}
	return matches;
}
