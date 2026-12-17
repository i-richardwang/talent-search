import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import { pageAt, type TablePage, tablePage } from "#/kernel/paging";
import { escapeLike } from "#/kernel/sql";
import { type Scope, withCorpusSnapshot } from "#/platform/db/snapshot";

/** 物化当前在用词视图，避免在同一查询的多个 CTE 中重复计算。 */
const IN_USE = sql`u as materialized (select word, people from term_in_use)`;

const headsOf = (excluded: boolean) => sql`heads as (
	select u.word, u.people, t.parent from u
	left join term t on t.word = u.word
	where (t.word is null or t.word = t.canonical)
		and coalesce(t.excluded, false) = ${excluded})`;

const SPELLINGS = sql`spellings as (
	select a.canonical as head, a.word from term a
	join u on u.word = a.word
	where a.word <> a.canonical)`;

const NARROWER = sql`narrower as (
	select t.parent as head, t.word, u.people from term t
	join u on u.word = t.word
	where t.parent is not null)`;

const aliasesOf = (heads: SQL) => sql`
	select head, array_agg(word order by word) as aliases
	from spellings where head in (${heads}) group by head`;

/** 按 review_word 队列判定待整理项（而非 reviewed_at 为空），因已退回但当前无人使用的词不会被重新收集。 */
const QUEUED = sql`queued as (
	select coalesce(t.canonical, r.word) as head from review_word r
	left join term t on t.word = r.word)`;

export type TermEntry = {
	canonical: string;
	parent: string | null;
	aliases: string[];
	people: number;
	pending: boolean;
};

export type TermDetail = Omit<TermEntry, "parent"> & {
	excluded: boolean;
	parent: { canonical: string; people: number } | null;
	children: { canonical: string; people: number }[];
};

export function listTerms(
	scope: Scope,
	needle: string,
	page: unknown,
	excluded: boolean,
): Promise<TablePage<TermEntry>> {
	const pattern = `%${escapeLike(needle.trim())}%`;
	const MATCHED = sql`with ${IN_USE}, ${headsOf(excluded)}, ${SPELLINGS},
		matched as (
			select h.* from heads h
			where h.word ilike ${pattern} or h.parent ilike ${pattern}
				or exists (select 1 from spellings s
					where s.head = h.word and s.word ilike ${pattern}))`;
	return withCorpusSnapshot(scope, async (store) => {
		const found = await store.execute<{ n: number }>(
			sql`${MATCHED} select count(*)::int as n from matched`,
		);
		const total = found.rows[0]?.n ?? 0;
		const at = pageAt(total, page);
		const { rows } = await store.execute<TermEntry>(sql`${MATCHED}, ${QUEUED},
			/* 先定这一页是哪几项，其他写法和判定只给这几项算 */
			shown as (
				select * from matched order by people desc, word
				limit ${at.limit} offset ${at.offset})
			select
				s.word as canonical,
				s.parent,
				coalesce(a.aliases, '{}') as aliases,
				s.people,
				s.word in (select head from queued) as pending
			from shown s
			left join (${aliasesOf(sql`select word from shown`)}) a on a.head = s.word
			order by s.people desc, s.word`);
		return tablePage(rows, total, at);
	});
}

export type TermTreeItem = {
	canonical: string;
	parent: string | null;
	aliases: string[];
	people: number;
	pending: boolean;
};

export function listTermTree(scope: Scope): Promise<TermTreeItem[]> {
	return withCorpusSnapshot(scope, async (store) => {
		const { rows } = await store.execute<TermTreeItem>(sql`
			with ${IN_USE}, ${headsOf(false)}, ${SPELLINGS}, ${QUEUED}
			select
				h.word as canonical,
				h.parent,
				coalesce(a.aliases, '{}') as aliases,
				h.people,
				h.word in (select head from queued) as pending
			from heads h
			left join (${aliasesOf(sql`select word from heads`)}) a on a.head = h.word
			order by h.people desc, h.word`);
		return rows;
	});
}

export function describeTerm(
	scope: Scope,
	word: string,
): Promise<TermDetail | null> {
	return withCorpusSnapshot(scope, async (store) => {
		const { rows } = await store.execute<TermDetail>(sql`
			with ${IN_USE}, ${SPELLINGS}, ${NARROWER}, ${QUEUED},
			named as (select coalesce(
				(select canonical from term where word = ${word}), ${word}) as word)
			select
				h.word as canonical,
				h.people,
				coalesce(t.excluded, false) as excluded,
				coalesce(a.aliases, '{}') as aliases,
				h.word in (select head from queued) as pending,
				(select json_build_object('canonical', p.word, 'people', p.people)
					from u p where p.word = t.parent) as parent,
				coalesce((
					select json_agg(json_build_object('canonical', d.word, 'people', d.people)
						order by d.people desc, d.word)
					from narrower d where d.head = h.word), '[]') as children
			from named n
			join u h on h.word = n.word
			left join term t on t.word = h.word
			left join (${aliasesOf(sql`select word from named`)}) a on a.head = h.word`);
		return rows[0] ?? null;
	});
}
