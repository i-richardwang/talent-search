import "@tanstack/react-start/server-only";
import type { SearchMode } from "#/kernel/search/turn";
import { escapeLike } from "#/kernel/sql";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { searchPersonCards } from "./people/cards";

const PEOPLE_MAX = 6;
const LISTS_MAX = 5;
const SEARCHES_MAX = 6;

export function quickLookup(account: string, q: string) {
	const raw = q.trim();
	const pattern = raw ? `%${escapeLike(raw)}%` : null;
	// 同一条连接上的查询只能一条一条发，这里按顺序读。
	return withReadSnapshot({ account }, async (c) => {
		const people = raw ? await searchPersonCards(c, raw, PEOPLE_MAX) : [];
		const lists = moduleEnabled("sourcing")
			? (
					await c.query<{ id: string; name: string }>(
						`select l.id, l.name
 from sourcing_list l
 where ($1::text is null or l.name ilike $1 or l.brief ilike $1)
 order by l.status asc, l.updated_at desc, l.id limit $2`,
						[pattern, LISTS_MAX],
					)
				).rows
			: [];
		const searches = await c.query<{
			turnId: string;
			rootTurnId: string;
			title: string;
			mode: SearchMode;
		}>(
			`select t.id as "turnId",t.root_turn_id as "rootTurnId", coalesce(nullif(root.raw_text, ''), '搜索记录') as title,
 case when root.raw_text <> '' then 'conversation' else 'keyword' end as mode
 from search_turn t
 join search_turn root on root.id = t.root_turn_id
 where t.owner_id = $1
   and not exists (select from search_turn child where child.parent_turn_id = t.id)
   and ($2::text is null or root.raw_text ilike $2 or t.raw_text ilike $2)
 order by t.created_at desc, t.id desc limit $3`,
			[account, pattern, SEARCHES_MAX],
		);
		return {
			people: people.map(
				({ ownerName: _, touchIntent: __, nextFollowUpAt: ___, ...card }) =>
					card,
			),
			lists,
			searches: searches.rows,
		};
	});
}
