import "@tanstack/react-start/server-only";
import type { FollowUpFilters } from "#/kernel/follow-ups";
import { listQueryText, pageAt, tablePage } from "#/kernel/paging";
import type { PersonRole } from "#/kernel/person-status";
import type { MemberStage } from "#/kernel/sourcing-list";
import { escapeLike } from "#/kernel/sql";
import { CAN_OPERATE_POOL } from "#/platform/db/access";
import { PERSON_ROLE, roleMatches } from "#/platform/db/person-role";
import type { PersonCard } from "#/platform/db/schema";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { TOUCH_ORDER } from "#/platform/db/touch-order";
import {
	assertModuleEnabled,
	moduleEnabled,
} from "#/platform/runtime/deployment";

export const FOLLOW_FIELDS = `p.owner_id as "ownerId",p.owner_name as "ownerName",p.owner_protected as "ownerProtected",
 p.touch_intent as "touchIntent",p.last_touched_at::text as "lastTouchedAt",p.next_follow_up_at::text as "nextFollowUpAt"`;

export type FollowFields = Pick<
	PersonCard,
	| "ownerId"
	| "ownerName"
	| "ownerProtected"
	| "touchIntent"
	| "lastTouchedAt"
	| "nextFollowUpAt"
>;

export const FALLBACK_TOUCH_AUTHOR = `left join lateral(select t.author_id from person_touch t
 where t.person_id=p.person_id order by ${TOUCH_ORDER} limit 1) f on p.owner_id is null and p.next_follow_up_at is not null`;

export function dueFor(viewer: string, today: string) {
	return `p.next_follow_up_at <= ${today} and coalesce(p.owner_id,f.author_id)=${viewer}`;
}

export function followDateFilter(param: string, today: string) {
	return `(${param}::text is null
 or ${param}='due' and p.next_follow_up_at <= ${today}
 or ${param}='week' and p.next_follow_up_at between ${today} and ${today}+7
 or ${param}='unset' and p.talent_type='外部候选人' and p.next_follow_up_at is null)`;
}

export type FollowUpRow = PersonRole &
	FollowFields & {
		personId: string;
		name: string;
		latestNotes: string;
		lists: { id: string; name: string; stage: MemberStage }[];
	};

export async function followUps(
	user: string,
	query: FollowUpFilters & { today?: string; page: number; q?: string },
) {
	assertModuleEnabled("pool");
	const q = listQueryText(query.q);
	const view = query.view ?? "due";
	return withReadSnapshot({ account: user }, async (c) => {
		const access = await c.query(
			`select 1 from auth_user u where u.id=$1 and u.banned is not true and ${CAN_OPERATE_POOL}`,
			[user],
		);
		if (!access.rowCount) throw new Error("需要外部人才库维护权限");
		const base = `from person_card p ${FALLBACK_TOUCH_AUTHOR}
 cross join (select coalesce($2::date,current_date) as today) calendar`;
		const {
			rows: [owner],
		} = await c.query<{ owns: boolean }>(
			"select exists(select from person_card p where p.owner_id=$1) as owns",
			[user],
		);
		const from = `${base}
 left join lateral(select t.notes from person_touch t where t.person_id=p.person_id and t.notes<>''
   order by ${TOUCH_ORDER} limit 1) last on true
 where (case when $3='owned' then p.owner_id=$1 else ${dueFor("$1", "calendar.today")} end)
 and ($4::text is null or p.touch_intent=$4)
 and ${followDateFilter("$5", "calendar.today")}
 and ($6::text is null or p.name ilike $6 or ${roleMatches("$6")} or last.notes ilike $6)`;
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
			`select p.person_id as "personId",p.name,${PERSON_ROLE},${FOLLOW_FIELDS},coalesce(last.notes,'') as "latestNotes"
 ${from} order by ${order} p.name,p.person_id limit $7 offset $8`,
			[...args, at.limit, at.offset],
		);
		const memberships =
			rows.length && moduleEnabled("sourcing")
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
			owns: owner?.owns ?? false,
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
