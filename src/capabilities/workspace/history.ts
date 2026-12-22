import "@tanstack/react-start/server-only";
import { inArray, sql } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import type { HistoryItem, HistoryPage } from "#/kernel/history";
import { escapeLike } from "#/kernel/sql";
import type { Actor } from "#/platform/auth/access";
import { searchTurn } from "#/platform/db/schema";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { searchTails } from "../search/turn-store";
import { recentSessions } from "./sessions";

const PAGE_MAX = 50;
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

function cursorOf(raw: unknown): [moment: string, id: string] | null {
	if (raw == null) return null;
	const invalid = () => new DomainError("历史记录游标无效");
	if (typeof raw !== "string" || raw.length > 160) throw invalid();
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw invalid();
	}
	if (!Array.isArray(value) || value.length !== 2) throw invalid();
	const [moment, id] = value;
	if (
		typeof moment !== "string" ||
		!MOMENT.test(moment) ||
		!Number.isFinite(Date.parse(moment)) ||
		typeof id !== "string" ||
		!/^[\w-]{1,64}$/.test(id)
	)
		throw invalid();
	return [moment, id];
}

/**
 * 本人的历史：对话按最近一次回复、独立搜索按最后一轮排在同一条时间线上翻页。
 * 对话发起或接着改过的搜索归在对话名下，还没定稿的回复发起的从它的过程里认；不能用 AI 助手的账号看到的就全是搜索。
 */
export async function listHistory(
	actor: Actor,
	{ size, after, q = "" }: { size: number; after?: unknown; q?: string },
): Promise<HistoryPage> {
	const cursor = cursorOf(after);
	const limit = Math.min(Math.max(Math.trunc(size) || 1, 1), PAGE_MAX);
	const owner = actor.id;
	const copilot = actor.abilities["copilot:use"];
	const needle = q.trim() ? `%${escapeLike(q.trim())}%` : null;

	return withCorpusSnapshot({ account: owner }, async (store) => {
		const linked = sql`
			select s.search_root_id as root from copilot_session s
			where s.owner_id = ${owner} and s.search_root_id is not null
			union
			select t.root_turn_id from copilot_session s
				join copilot_message m on m.session_id = s.id
				cross join lateral jsonb_array_elements(m.searches) ref
				join search_turn t on t.id = ref->>'turnId' and t.owner_id = s.owner_id
			where s.owner_id = ${owner}
			union
			select t.root_turn_id from run r
				join run_event e on e.run_id = r.id and e.type = 'search'
				join search_turn t on t.id = e.payload->'search'->>'turnId' and t.owner_id = r.owner_id
			where r.kind = 'copilot' and r.owner_id = ${owner}`;
		const timeline = sql`
			select 'search' as kind, t.id, t.created_at as moment
			from search_turn t join search_turn root on root.id = t.root_turn_id
			where t.owner_id = ${owner}
				and not exists (select from search_turn next where next.parent_turn_id = t.id)
				${needle ? sql`and (root.raw_text ilike ${needle} or t.raw_text ilike ${needle})` : sql``}
				${
					copilot
						? sql`and not exists (select from linked where linked.root = t.root_turn_id)
			union all
			select 'session', s.id, s.updated_at from copilot_session s
			where s.owner_id = ${owner} ${needle ? sql`and s.title ilike ${needle}` : sql``}`
						: sql``
				}`;
		const { rows } = await store.execute<{
			total: number;
			kind: HistoryItem["kind"] | null;
			id: string;
			moment: string;
		}>(sql`
			with ${copilot ? sql`linked as (${linked}),` : sql``}
			timeline as materialized (${timeline}),
			page as (
				select * from timeline
				${cursor ? sql`where (moment, id) < (${cursor[0]}::timestamptz, ${cursor[1]})` : sql``}
				order by moment desc, id desc limit ${limit + 1})
			select counted.total, page.kind, page.id,
				to_char(page.moment at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' as moment
			from (select count(*)::int as total from timeline) counted
				left join page on true
			order by page.moment desc, page.id desc`);
		const keys = rows.filter((row) => row.kind !== null);
		const shown = keys.slice(0, limit);
		const idsOf = (kind: HistoryItem["kind"]) =>
			shown.filter((row) => row.kind === kind).map((row) => row.id);
		const searchIds = idsOf("search");
		const sessionIds = idsOf("session");
		const items = new Map<string, HistoryItem>();
		if (searchIds.length)
			for (const row of await searchTails(
				store,
				inArray(searchTurn.id, searchIds),
				searchIds.length,
			))
				items.set(row.turnId, { kind: "search", ...row });
		if (sessionIds.length)
			for (const row of await recentSessions(store, sessionIds))
				items.set(row.sessionId, { kind: "session", ...row });
		const last = shown.at(-1);
		return {
			total: rows[0]?.total ?? 0,
			rows: shown.flatMap((row) => items.get(row.id) ?? []),
			next:
				keys.length > limit && last
					? JSON.stringify([last.moment, last.id])
					: null,
		};
	});
}
