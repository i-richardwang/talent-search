import "@tanstack/react-start/server-only";
import { CAN_OPERATE_POOL } from "#/db/pool-access";
import { withReadSnapshot } from "#/db/snapshot";
import { TOUCH_ORDER } from "#/db/touch-order";
import type { FollowUpFilters } from "#/lib/follow-ups";
import { listQueryText, pageAt, tablePage } from "#/lib/paging";
import type { MemberStage } from "#/lib/sourcing-list";
import { escapeLike } from "#/lib/sql";

/** 无显式负责人时的历史回退作者：只对未分配且有约定跟进日的外部候选人查最近一条联系的作者。 */
export const FALLBACK_TOUCH_AUTHOR = `left join lateral(select t.author_id from person_touch t
 where t.person_id=p.person_id order by ${TOUCH_ORDER} limit 1) f on p.owner_id is null and p.next_follow_up_at is not null`;

/** 首页待跟进与「我的跟进」共用的到期口径；`viewer` 与 `today` 是调用处的 SQL 表达式。 */
export function dueFor(viewer: string, today: string) {
	return `p.next_follow_up_at <= ${today} and coalesce(p.owner_id,f.author_id)=${viewer}`;
}

/** 外部候选人的跟进日期筛选（`due` / `week` / `unset`），供我的跟进、人才池与寻访清单共用。 */
export function followDateFilter(param: string, today: string) {
	return `(${param}::text is null
 or ${param}='due' and p.next_follow_up_at <= ${today}
 or ${param}='week' and p.next_follow_up_at between ${today} and ${today}+7
 or ${param}='unset' and p.talent_type='外部候选人' and p.next_follow_up_at is null)`;
}

export type FollowUpRow = {
	personId: string;
	name: string;
	company: string;
	title: string;
	touchIntent: string;
	lastTouchedAt: string | null;
	nextFollowUpAt: string | null;
	latestNotes: string;
	/** 此人所在的进行中寻访清单，只列当前账号看得到的。 */
	lists: { id: string; name: string; stage: MemberStage }[];
};

/**
 * 本人的跟进队列：「待我跟进」与首页待跟进同一口径，「我负责的」是本人负责的全部可见外部候选人。
 * 两个视图的人数、当前页的人和他们所在的进行中清单在同一快照里读出。
 */
export function followUps(
	user: string,
	query: FollowUpFilters & { today?: string; page: number; q?: string },
) {
	const q = listQueryText(query.q);
	const view = query.view ?? "due";
	return withReadSnapshot({ account: user }, async (c) => {
		const access = await c.query(
			`select 1 from auth_user u where u.id=$1 and u.banned is not true and ${CAN_OPERATE_POOL}`,
			[user],
		);
		if (!access.rowCount) throw new Error("需要人才池维护权限");
		const base = `from person_card p ${FALLBACK_TOUCH_AUTHOR}
 cross join (select coalesce($2::date,current_date) as today) calendar`;
		const {
			rows: [counts],
		} = await c.query<{ due: number; owned: number }>(
			`select count(*) filter(where ${dueFor("$1", "calendar.today")})::int as due,
 count(*) filter(where p.owner_id=$1)::int as owned ${base}`,
			[user, query.today ?? null],
		);
		const from = `${base}
 left join lateral(select t.notes from person_touch t where t.person_id=p.person_id and t.notes<>''
   order by ${TOUCH_ORDER} limit 1) last on true
 where (case when $3='owned' then p.owner_id=$1 else ${dueFor("$1", "calendar.today")} end)
 and ($4::text is null or p.touch_intent=$4)
 and ${followDateFilter("$5", "calendar.today")}
 and ($6::text is null or p.name ilike $6 or p.recent_company ilike $6 or p.recent_title ilike $6 or last.notes ilike $6)`;
		const args = [
			user,
			query.today ?? null,
			view,
			query.intent ?? null,
			view === "owned" ? (query.follow ?? null) : null,
			q ? `%${escapeLike(q)}%` : null,
		];
		const total =
			(await c.query<{ n: number }>(`select count(*)::int as n ${from}`, args))
				.rows[0]?.n ?? 0;
		const at = pageAt(total, query.page);
		const order =
			query.sort === "recent"
				? "p.last_touched_at desc nulls last,"
				: query.sort === "name"
					? ""
					: "p.next_follow_up_at asc nulls last,";
		const { rows } = await c.query<Omit<FollowUpRow, "lists">>(
			`select p.person_id as "personId",p.name,p.recent_company as company,p.recent_title as title,
 p.touch_intent as "touchIntent",p.last_touched_at::text as "lastTouchedAt",
 p.next_follow_up_at::text as "nextFollowUpAt",coalesce(last.notes,'') as "latestNotes"
 ${from} order by ${order} p.name,p.person_id limit $7 offset $8`,
			[...args, at.limit, at.offset],
		);
		const memberships = rows.length
			? (
					await c.query<FollowUpRow["lists"][number] & { personId: string }>(
						`select m.person_id as "personId",l.id,l.name,m.stage from sourcing_list_member m
 join sourcing_list l on l.id=m.list_id
 where m.person_id=any($1) and l.status='active' order by l.updated_at desc,l.id`,
						[rows.map((row) => row.personId)],
					)
				).rows
			: [];
		const byPerson = Map.groupBy(memberships, (m) => m.personId);
		return {
			counts: counts ?? { due: 0, owned: 0 },
			table: tablePage(
				rows.map((row) => ({
					...row,
					lists: (byPerson.get(row.personId) ?? []).map(
						({ personId: _, ...list }) => list,
					),
				})),
				total,
				at,
			),
		};
	});
}
