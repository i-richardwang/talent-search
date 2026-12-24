import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import type { Seek } from "#/kernel/search/query";
import { catalogExperience } from "#/platform/db/catalog-schema";
import type { DbExecutor } from "#/platform/db/snapshot";

/** 一条条件命中的段，按列存成数组：在应用角色下取出，原样绑进只读角色的查询，执行期间不建任何表。 */
export type Hits = {
	ids: string;
	routes: string;
	phrases: string;
	engagements: string;
};

type Matching<T> = { value: T } | { problem: string };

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
): Promise<Matching<T>> {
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

export const ofPeople = (personIds?: readonly string[]): SQL =>
	personIds
		? sql`e.person_id = any(${sql.param(personIds)}::text[])`
		: sql`true`;

/**
 * 简历原文里写到的段：在经历行里就地匹配，由行级安全挡住看不见的，不经没有行级安全的说法词典。
 * 目录视图不带原文，视图只用来认出去重后算数的那一份。
 */
export const describedIn = (matched: SQL): SQL => sql`experience e
	where e.description <> '' and ${matched} and e.id in (select id from ${catalogExperience()})`;

/**
 * 命中的说法：字面对得上的，加上词表里与它同义的。同义词从词表直接找，不靠库里有没有别人写过。
 * 词典没有行级安全，先只取命中的编号，文字连上看得见的经历才取；
 * 限定人员时先圈出这些人自己的说法再匹配，不读别人的，与不限定时在他们身上得到的结果一致。
 */
function saidIn(patterns: SQL, personIds?: readonly string[]): SQL {
	const matched = sql`p.text ~* any(${patterns}) or p.text in (select word from same)`;
	return personIds
		? sql`own as materialized (
				select ep.experience_id, ep.route, ep.engagement, p.text
				from ${catalogExperience()} e
				join experience_phrase ep on ep.experience_id = e.id
				join phrase p on p.id = ep.phrase_id
				where ${ofPeople(personIds)}
			), said as (select * from own p where ${matched})`
		: sql`matched as materialized (select p.id from phrase p where ${matched}),
			said as (
				select ep.experience_id, ep.route, ep.engagement, p.text
				from matched m
				join experience_phrase ep on ep.phrase_id = m.id
				join phrase p on p.id = ep.phrase_id
				join ${catalogExperience()} e on e.id = ep.experience_id
			)`;
}

/** 先对空串执行正则校验，确保空语料下也能发现无效正则；写错时指出是哪一条。 */
async function invalidPattern(
	store: DbExecutor,
	patterns: readonly string[],
): Promise<string | null> {
	const checked = await matching(store, () =>
		store.execute(
			sql`select '' ~* pattern from unnest(${sql.param(patterns)}::text[]) as pattern`,
		),
	);
	if ("value" in checked) return null;
	for (const pattern of patterns) {
		const single = await matching(
			store,
			() => store.execute(sql`select '' ~* ${pattern}`),
			`正则「${pattern}」`,
		);
		if ("problem" in single) return single.problem;
	}
	return checked.problem;
}

/** 一条条件字面命中的全部段与命中在哪一处；一次查询取完，命中的编号不回到应用再传回去。 */
export async function hitsOf(
	store: DbExecutor,
	{ patterns }: Seek,
	personIds?: readonly string[],
): Promise<Matching<Hits>> {
	const invalid = await invalidPattern(store, patterns);
	if (invalid) return { problem: invalid };
	const asked = sql`${sql.param(patterns)}::text[]`;
	return matching(store, async () => {
		const { rows } = await store.execute<Hits>(sql`
			with same as materialized (
				select t.word from term t
				where t.canonical in (
					select g.canonical from term g where g.word ~* any(${asked}))
			), ${saidIn(asked, personIds)}
			select coalesce(array_agg(h.experience_id), '{}')::text as ids,
				coalesce(array_agg(h.route), '{}')::text as routes,
				coalesce(array_agg(h.phrase), '{}')::text as phrases,
				coalesce(array_agg(h.engagement), '{}')::text as engagements
			from (
				select experience_id, route, case when route = 'skill' then text end as phrase, engagement
				from said
				union all
				select e.id, 'description', null, null
				from ${describedIn(sql`e.description ~* any(${asked})`)} and ${ofPeople(personIds)}
			) h`);
		return rows[0] as Hits;
	});
}
