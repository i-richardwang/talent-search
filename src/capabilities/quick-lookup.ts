import "@tanstack/react-start/server-only";
import { escapeLike } from "#/kernel/sql";
import type { Actor } from "#/platform/auth/access";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { searchPersonCards } from "./people/cards";
import { listHistory } from "./workspace/history";

const PEOPLE_MAX = 6;
const LISTS_MAX = 5;
const HISTORY_MAX = 8;

export async function quickLookup(actor: Actor, q: string) {
	const raw = q.trim();
	const [found, history] = await Promise.all([
		lookupRecords(actor.id, raw),
		listHistory(actor, { size: HISTORY_MAX, q: raw }),
	]);
	return { ...found, history: history.rows };
}

function lookupRecords(account: string, raw: string) {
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
		return {
			people: people.map(
				({ ownerName: _, touchIntent: __, nextFollowUpAt: ___, ...card }) =>
					card,
			),
			lists,
		};
	});
}
