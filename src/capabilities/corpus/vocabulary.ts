import "@tanstack/react-start/server-only";
import { setImmediate } from "node:timers/promises";
import type { Rejudge } from "#/kernel/task";
import { embedConfigured } from "#/platform/ai/embed";
import type { CorpusClient, CorpusWriter } from "#/platform/db/corpus-session";
import { embed } from "./embed";
import {
	busyWords,
	byJudge,
	collect,
	judged,
	type Member,
	type Question,
	remove,
} from "./judgment";
import type { Report } from "./report";
import { guideIdentity } from "./review-guide";
import {
	conform,
	type Decision,
	nearest,
	place,
	rename,
	type Table,
	validate,
} from "./vocabulary-rules";

export async function read(client: CorpusClient): Promise<Table> {
	const { rows } = await client.query<{
		word: string;
		canonical: string;
		alias_sent_back: boolean;
		parent: string | null;
		excluded: boolean;
		reviewed_at: Date | null;
	}>(
		"select word, canonical, alias_sent_back, parent, excluded, reviewed_at from term",
	);
	const table: Table = new Map(
		rows.map((row) => [
			row.word,
			{
				canonical: row.canonical,
				aliasSentBack: row.alias_sent_back,
				excluded: row.excluded,
				parent: row.parent,
				reviewedAt: row.reviewed_at,
			},
		]),
	);
	validate(table);
	return table;
}

// 同语句批量写入父子词条，利用 Postgres 语句末外键检查避免插入顺序依赖。
async function write(client: CorpusClient, decisions: [string, Decision][]) {
	if (decisions.length === 0) return;
	await client.query(
		`insert into term (word, canonical, parent, excluded, reviewed_at, alias_sent_back)
		 select * from unnest(
		   $1::text[], $2::text[], $3::text[], $4::boolean[], $5::timestamptz[], $6::boolean[])
		 on conflict (word) do update
		 set canonical = excluded.canonical,
		     parent = excluded.parent,
		     excluded = excluded.excluded,
		     reviewed_at = excluded.reviewed_at,
		     alias_sent_back = excluded.alias_sent_back`,
		[
			decisions.map(([word]) => word),
			decisions.map(([, decision]) => decision.canonical),
			decisions.map(([, decision]) => decision.parent),
			decisions.map(([, decision]) => decision.excluded),
			decisions.map(([, decision]) => decision.reviewedAt),
			decisions.map(([, decision]) => decision.aliasSentBack),
		],
	);
}

async function vocabulary(client: CorpusClient) {
	const { rows } = await client.query<{
		word: string;
		people: number;
		alias: boolean;
	}>(
		`select u.word, u.people, coalesce(t.word <> t.canonical, false) as alias
		 from term_in_use u left join term t on t.word = u.word
		 order by u.word`,
	);
	const member = ({ word, people }: Member): Member => ({ word, people });
	return {
		aliases: rows.filter((row) => row.alias).map(member),
		heads: rows.filter((row) => !row.alias).map(member),
	};
}

export async function applyJudgments(
	client: CorpusClient,
	report: Report,
): Promise<void> {
	const rows = await judged(client, guideIdentity());
	if (rows.length === 0) return;

	const now = new Date();
	const table = await read(client);
	const changed = new Map<string, Decision>();
	const lines: string[] = [];
	const tally = { alone: 0, excluded: 0, invalid: 0, same: 0, under: 0 };
	for (const row of rows) {
		const verdict = conform(
			row.judgment,
			row.word,
			row.near.map((one) => one.word),
		);
		const decisions = verdict ? place(table, row.word, verdict, now) : [];
		if (!verdict || decisions.length === 0) {
			tally.invalid++;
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
	await client.query("begin");
	try {
		await write(client, [...changed]);
		await remove(
			client,
			rows.map((row) => row.id),
		);
		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	}

	report(
		`  生效 ${rows.length} 个词的判定（${byJudge(rows)}）：同一件事 ${tally.same} 个，` +
			`属于 ${tally.under} 个，自成一项 ${tally.alone} 个，不是能力 ${tally.excluded} 个` +
			(tally.invalid ? `，不成判断 ${tally.invalid} 个` : ""),
	);
	for (const line of lines) report(line);
}

export async function renameItems(
	client: CorpusClient,
	report: Report,
): Promise<void> {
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
	if (changed.length === 0) return;
	await write(client, changed);
	const renamed = changed.filter(
		([word, decision]) => heads.has(word) && decision.canonical !== word,
	);
	report(`  按现在的人数换了 ${renamed.length} 项的名字`);
	for (const [word, decision] of renamed)
		report(`    ${word} 改叫 ${decision.canonical}`);
}

export async function sendBack(
	client: CorpusClient,
	report: Report,
	rejudge: Rejudge,
): Promise<void> {
	const { rowCount } =
		rejudge.scope === "term"
			? await client.query(
					`with recursive item(word) as (
					   select canonical from term where word = $1
					   union
					   select c.word from item i
					   join term c on c.parent = i.word and $2
					 ), returned as (
					   update term t set reviewed_at = null, alias_sent_back = t.word <> t.canonical
					   from item i where t.canonical = i.word returning t.word
					 ), discarded as (
					   delete from review_word where word in (select word from returned)
					 ) select word from returned`,
					[rejudge.word, rejudge.branch],
				)
			: await client.query(
					`with returned as (
					   update term set reviewed_at = null, alias_sent_back = word <> canonical
					   where excluded or $1 returning word
					 ), discarded as (
					   delete from review_word where word in (select word from returned)
					 ) select word from returned`,
					[rejudge.scope === "all"],
				);
	const range =
		rejudge.scope === "all"
			? "整张词表"
			: rejudge.scope === "excluded"
				? "判成不是能力的词"
				: `「${rejudge.word}」${rejudge.branch ? "连同它的细分" : ""}`;
	report(`  ${range}退回重新判定，共 ${rowCount ?? 0} 个词`);
}

export async function collectWords(
	{ client, outsideWriter }: CorpusWriter,
	report: Report,
): Promise<void> {
	if (!embedConfigured()) {
		report("  未配置嵌入端点，找不出相近的写法，这一轮不收集要判的词");
		return;
	}
	const identity = guideIdentity();
	const vectors = new Map<string, number[]>();
	// 嵌入期间释放了写者锁，语料可能变化；重新拿锁后按最新词表重算待判集并仅补算缺失向量。
	while (true) {
		const table = await read(client);
		const all = await vocabulary(client);
		const busy = await busyWords(client, identity);
		const words = [...all.heads, ...all.aliases];
		const due = words.filter(
			(one) => !busy.has(one.word) && !table.get(one.word)?.reviewedAt,
		);
		const pool = all.heads.filter((one) => !table.get(one.word)?.excluded);
		const missing = [
			...new Set([...pool, ...due].map((one) => one.word)),
		].filter((word) => !vectors.has(word));
		if (due.length && missing.length) {
			const embedded = await outsideWriter(() => embed(missing, report));
			for (const [i, word] of missing.entries())
				vectors.set(word, embedded[i] as number[]);
			continue;
		}
		const decided = words.filter(
			(one) => table.get(one.word)?.reviewedAt,
		).length;
		report(
			`  词表 ${words.length} 个词，其中 ${decided} 个已经判过；队列里还有 ${busy.size} 个词`,
		);
		report(`  ${due.length} 个词要判`);
		if (!due.length) return;
		const vectorOf = (one: Member) => vectors.get(one.word) as number[];
		const people = new Map(pool.map((one) => [one.word, one.people]));
		const near = nearest(
			pool.map((one) => one.word),
			pool.map(vectorOf),
		);
		const questions: Question[] = [];
		for (const one of due) {
			// 大词表全量近邻计算耗时较长，定期让出事件循环避免阻塞在线请求。
			if (questions.length % 16 === 0) await setImmediate();
			questions.push({
				...one,
				near: near(one.word, vectorOf(one)).map((word) => ({
					people: people.get(word) ?? 0,
					word,
				})),
			});
		}
		await collect(client, identity, questions);
		return;
	}
}
