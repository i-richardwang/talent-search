import "@tanstack/react-start/server-only";
import { setImmediate } from "node:timers/promises";
import type { Rejudge } from "#/kernel/task";
import { pool } from "#/platform/db";
import { termLock } from "#/platform/db/locks";
import { SHORT_ROUTES } from "#/platform/db/schema";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import {
	busyWords,
	byJudge,
	collect,
	conformTo,
	forget,
	judged,
	type Member,
	type Question,
	remove,
	retract,
	SHAREABLE,
} from "./judgment";
import type { Report } from "./report";
import { reviewVersion } from "./review-guide";
import {
	type Decision,
	interleave,
	NEAR,
	nearest,
	place,
	rename,
	type Table,
	validate,
} from "./vocabulary-rules";

/** 判定一次生效一批，每批一个短事务：整轮中途停下时已生效的批不丢。 */
const APPLY_BATCH = 200;
const COLLECT_BATCH = 500;

export async function read(client: Queryable): Promise<Table> {
	const { rows } = await client.query<{
		word: string;
		canonical: string;
		alias_sent_back: boolean;
		parent: string | null;
		excluded: boolean;
		coined: boolean;
		reviewed_at: Date | null;
	}>(
		"select word, canonical, alias_sent_back, parent, excluded, coined, reviewed_at from term",
	);
	const table: Table = new Map(
		rows.map((row) => [
			row.word,
			{
				canonical: row.canonical,
				aliasSentBack: row.alias_sent_back,
				excluded: row.excluded,
				coined: row.coined,
				parent: row.parent,
				reviewedAt: row.reviewed_at,
			},
		]),
	);
	validate(table);
	return table;
}

// 同语句批量写入父子词条，利用 Postgres 语句末外键检查避免插入顺序依赖。
async function write(client: Queryable, decisions: [string, Decision][]) {
	if (decisions.length === 0) return;
	await client.query(
		`insert into term (word, canonical, parent, excluded, coined, reviewed_at, alias_sent_back)
		 select * from unnest(
		   $1::text[], $2::text[], $3::text[], $4::boolean[], $5::boolean[], $6::timestamptz[], $7::boolean[])
		 on conflict (word) do update
		 set canonical = excluded.canonical,
		     parent = excluded.parent,
		     excluded = excluded.excluded,
		     coined = excluded.coined,
		     reviewed_at = excluded.reviewed_at,
		     alias_sent_back = excluded.alias_sent_back`,
		[
			decisions.map(([word]) => word),
			decisions.map(([, decision]) => decision.canonical),
			decisions.map(([, decision]) => decision.parent),
			decisions.map(([, decision]) => decision.excluded),
			decisions.map(([, decision]) => decision.coined),
			decisions.map(([, decision]) => decision.reviewedAt),
			decisions.map(([, decision]) => decision.aliasSentBack),
		],
	);
}

type Word = Member & { writers: number };

async function vocabulary(client: Queryable) {
	const { rows } = await client.query<Word & { alias: boolean }>(
		`select u.word, u.people, u.writers, coalesce(t.word <> t.canonical, false) as alias
		 from term_in_use u left join term t on t.word = u.word
		 where ${SHAREABLE}
		 order by u.word`,
	);
	const word = ({ word, people, writers }: Word): Word => ({
		people,
		word,
		writers,
	});
	return {
		aliases: rows.filter((row) => row.alias).map(word),
		heads: rows.filter((row) => !row.alias).map(word),
	};
}

export async function applyJudgments(
	report: Report,
	signal?: AbortSignal,
): Promise<void> {
	const fnVersion = reviewVersion();
	const lines: string[] = [];
	const judges: Parameters<typeof byJudge>[0] = [];
	const tally = { alone: 0, excluded: 0, invalid: 0, same: 0, under: 0 };
	while (true) {
		signal?.throwIfAborted();
		const applied = await withTransaction(async (client) => {
			await termLock(client);
			const rows = await judged(client, fnVersion, APPLY_BATCH);
			if (rows.length === 0) return 0;
			const now = new Date();
			const table = await read(client);
			const changed = new Map<string, Decision>();
			const rejected: string[] = [];
			for (const row of rows) {
				const verdict = conformTo(row, row.judgment);
				const decisions = verdict ? place(table, row.word, verdict, now) : [];
				if (!verdict || decisions.length === 0) {
					tally.invalid++;
					rejected.push(row.inputKey);
					continue;
				}
				tally[verdict.kind]++;
				for (const [word, decision] of decisions) changed.set(word, decision);
				const own = table.get(row.word);
				if (own?.excluded) lines.push(`    ${row.word} 不是能力`);
				else if (own && own.canonical !== row.word)
					lines.push(`    ${row.word} → ${own.canonical}`);
				else if (own?.parent) lines.push(`    ${row.word} 属于 ${own.parent}`);
			}
			await write(client, [...changed]);
			await retract(client, fnVersion, rejected);
			await remove(
				client,
				rows.map((row) => row.id),
			);
			judges.push(...rows);
			return rows.length;
		});
		if (applied < APPLY_BATCH) break;
	}
	if (judges.length === 0) return;
	report(
		`  生效 ${judges.length} 个词的判定（${byJudge(judges)}）：同一件事 ${tally.same} 个，` +
			`属于 ${tally.under} 个，自成一项 ${tally.alone} 个，不是能力 ${tally.excluded} 个` +
			(tally.invalid ? `，不成判断 ${tally.invalid} 个` : ""),
	);
	for (const line of lines) report(line);
}

export async function renameItems(
	report: Report,
	signal?: AbortSignal,
): Promise<void> {
	signal?.throwIfAborted();
	const { heads, changed } = await withTransaction(async (client) => {
		await termLock(client);
		const table = await read(client);
		const { rows } = await client.query<{ word: string; writers: number }>(
			"select word, writers from term_in_use where writers > 0",
		);
		const heads = new Set(
			[...table.keys()].filter((word) => table.get(word)?.canonical === word),
		);
		const changed = rename(
			table,
			new Map(rows.map((row) => [row.word, row.writers])),
		);
		await write(client, changed);
		return { changed, heads };
	});
	const renamed = changed.filter(
		([word, decision]) => heads.has(word) && decision.canonical !== word,
	);
	if (changed.length === 0) return;
	report(`  按现在的人数换了 ${renamed.length} 项的名字`);
	for (const [word, decision] of renamed)
		report(`    ${word} 改叫 ${decision.canonical}`);
}

export async function sendBack(
	report: Report,
	rejudge: Rejudge,
	signal?: AbortSignal,
): Promise<void> {
	signal?.throwIfAborted();
	const count = await withTransaction(async (client) => {
		await termLock(client);
		const { rows } =
			rejudge.scope === "term"
				? await client.query<{ word: string }>(
						`with recursive item(word) as (
						   select canonical from term where word = $1
						   union
						   select c.word from item i
						   join term c on c.parent = i.word and $2
						 )
						 update term t set reviewed_at = null, alias_sent_back = t.word <> t.canonical
						 from item i where t.canonical = i.word returning t.word`,
						[rejudge.word, rejudge.branch],
					)
				: await client.query<{ word: string }>(
						`update term set reviewed_at = null, alias_sent_back = word <> canonical
						 where excluded or $1 returning word`,
						[rejudge.scope === "all"],
					);
		await forget(
			client,
			rows.map((row) => row.word),
		);
		return rows.length;
	});
	const range =
		rejudge.scope === "all"
			? "整张词表"
			: rejudge.scope === "excluded"
				? "判成不是能力的词"
				: `「${rejudge.word}」${rejudge.branch ? "连同它的细分" : ""}`;
	report(`  ${range}退回重新判定，共 ${count} 个词`);
}

/** 进词表的那几路说法（能力词与岗位名），与 term_in_use 的口径一致。 */
const IN_VOCABULARY = SHORT_ROUTES.map((route) => `'${route}'`).join(", ");

/** 常和这些词写在同一段经历里的词，按共同出现的经历占两者全部经历的比例排序。 */
async function writtenTogether(
	client: Queryable,
	words: readonly string[],
): Promise<Map<string, string[]>> {
	const { rows } = await client.query<{ word: string; others: string[] }>(
		`with due as (
		   select p.id, p.text as word from phrase p where p.text = any($1::text[])
		 ), size as (
		   select phrase_id, count(*)::int as n from experience_phrase
		   where route in (${IN_VOCABULARY}) group by phrase_id
		 ), pair as (
		   select d.word, d.id, other.phrase_id, count(*)::int as shared
		   from due d
		   join experience_phrase mine on mine.phrase_id = d.id and mine.route in (${IN_VOCABULARY})
		   join experience_phrase other on other.experience_id = mine.experience_id
		     and other.route in (${IN_VOCABULARY}) and other.phrase_id <> d.id
		   group by d.word, d.id, other.phrase_id
		 ), ranked as (
		   select pair.word, p.text as other,
		     row_number() over (
		       partition by pair.word
		       order by pair.shared::float8 / (a.n + b.n - pair.shared) desc, p.text
		     ) as rank
		   from pair
		   join size a on a.phrase_id = pair.id
		   join size b on b.phrase_id = pair.phrase_id
		   join phrase p on p.id = pair.phrase_id
		 )
		 select word, array_agg(other order by rank) as others
		 from ranked where rank <= $2 group by word`,
		[words, NEAR * 2],
	);
	return new Map(rows.map((row) => [row.word, row.others]));
}

/**
 * 给每个还没判过的词配上参考词再入队：一路是字面相近的写法，一路是常写在同一段经历里的词，
 * 两路都只用库里已有的数据，不调任何模型。
 */
export async function collectWords(
	report: Report,
	signal?: AbortSignal,
): Promise<void> {
	signal?.throwIfAborted();
	const fnVersion = reviewVersion();
	const table = await read(pool);
	const all = await vocabulary(pool);
	const busy = await busyWords(pool, fnVersion);
	const words = [...all.heads, ...all.aliases];
	const due = words.filter(
		(one) => !busy.has(one.word) && !table.get(one.word)?.reviewedAt,
	);
	const decided = words.filter((one) => table.get(one.word)?.reviewedAt).length;
	report(
		`  词表 ${words.length} 个词，其中 ${decided} 个已经判过；队列里还有 ${busy.size} 个词`,
	);
	report(`  ${due.length} 个词要判`);
	if (due.length === 0) return;

	const candidates = all.heads.filter((one) => !table.get(one.word)?.excluded);
	const people = new Map(candidates.map((one) => [one.word, one.people]));
	const literal = nearest(candidates.map((one) => one.word));
	for (let start = 0; start < due.length; start += COLLECT_BATCH) {
		signal?.throwIfAborted();
		const batch = due.slice(start, start + COLLECT_BATCH);
		const together = await writtenTogether(
			pool,
			batch.map((one) => one.word),
		);
		const questions: Question[] = [];
		for (const one of batch) {
			// 词表大时逐词找参考词耗时较长，定期让出事件循环避免阻塞在线请求。
			if (questions.length % 64 === 0) {
				signal?.throwIfAborted();
				await setImmediate();
			}
			const cooccurring = (together.get(one.word) ?? [])
				.map((word) => table.get(word)?.canonical ?? word)
				.filter((word) => word !== one.word && people.has(word));
			questions.push({
				...one,
				near: interleave(literal(one.word), cooccurring).map((word) => ({
					people: people.get(word) ?? 0,
					word,
				})),
			});
		}
		await collect(pool, fnVersion, questions);
	}
}
