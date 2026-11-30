import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import type { db } from "#/db";
import { auditEvent } from "#/db/schema";
import { withReadSnapshot } from "#/db/snapshot";
import {
	ACCESS_ACTIONS,
	type AccountAction,
	type AuditAction,
	type AuditView,
	type PEOPLE_ACTIONS,
} from "#/lib/audit";
import { pageAt, type TablePage, tablePage } from "#/lib/paging";
import { escapeLike } from "#/lib/sql";

type Store = Pick<typeof db, "insert">;
type PeopleAction = (typeof PEOPLE_ACTIONS)[number];
type PeopleEvent = { personIds: readonly string[] } & (
	| { action: "derive-read"; userId?: never }
	| { action: Exclude<PeopleAction, "derive-read">; userId: string }
);

export async function recordSearch(store: Store, userId: string, text: string) {
	await store.insert(auditEvent).values({ userId, action: "search", text });
}

/** 一次提供资料或变更成员关系记一个事件。调用方可传业务事务的连接。 */
export async function recordPeople(
	client: Pick<PoolClient, "query">,
	{ action, userId, personIds }: PeopleEvent,
) {
	if (!personIds.length) return;
	await client.query(
		"insert into audit_event(action,user_id,person_ids) values($1,$2,$3)",
		[action, userId, [...new Set(personIds)]],
	);
}

export async function recordAccount(
	store: Store,
	userId: string,
	action: AccountAction,
	accountId: string,
) {
	await store.insert(auditEvent).values({ userId, action, accountId });
}

export type AuditRow = {
	id: number;
	at: string;
	username: string;
	name: string;
	action: AuditAction;
	people: number;
	/** 单人事件直接显示对象；多人事件按需读取人员明细。 */
	personId: string | null;
	personName: string | null;
	text: string | null;
	accountUsername: string | null;
	accountName: string | null;
	runId: number | null;
};

export async function listAudit(
	needle: string,
	page: unknown,
	view: AuditView = "operations",
): Promise<TablePage<AuditRow>> {
	const params: unknown[] = [];
	const filter =
		view === "operations"
			? "a.user_id is not null"
			: "a.action = any($1::text[])";
	if (view === "access") params.push(ACCESS_ACTIONS);
	let match = "";
	if (needle.trim()) {
		params.push(`%${escapeLike(needle.trim())}%`);
		const pattern = `$${params.length}`;
		match = `and (u.username ilike ${pattern} or coalesce(u.name,'外部解析服务') ilike ${pattern}
			or t.username ilike ${pattern} or t.name ilike ${pattern} or a.text ilike ${pattern}
			or a.person_ids && array(select person_id from person_card where name ilike ${pattern} or emp_id ilike ${pattern})
			or exists (select from unnest(a.person_ids) id where id ilike ${pattern}))`;
	}
	const from = `from audit_event a left join auth_user u on u.id=a.user_id
		left join auth_user t on t.id=a.account_id where ${filter} ${match}`;
	return withReadSnapshot("all", async (client) => {
		const found = await client.query<{ n: number }>(
			`select count(*)::int as n ${from}`,
			params,
		);
		const total = found.rows[0]?.n ?? 0;
		const at = pageAt(total, page);
		const { rows } = await client.query<AuditRow>(
			`select page.*, e.name as "personName", r.id as "runId" from (
				select a.id, to_char(a.at,'YYYY-MM-DD HH24:MI:SS') as at,
				coalesce(u.username,'') as username, coalesce(u.name,'外部解析服务') as name, a.action,
				coalesce(cardinality(a.person_ids),0) as people,
				case when cardinality(a.person_ids)=1 then a.person_ids[1] end as "personId",
				a.text,t.username as "accountUsername",t.name as "accountName"
				${from} order by a.id desc limit ${at.limit} offset ${at.offset}
			) page left join person_card e on e.person_id=page."personId"
			left join task_run r on r.request_event_id=page.id order by page.id desc`,
			params,
		);
		return tablePage(rows, total, at);
	});
}

type AuditPerson = {
	personId: string;
	name: string | null;
	empId: string | null;
};
export type AuditPeople = {
	action: AuditAction;
	people: TablePage<AuditPerson>;
};

/** 管理员复查已记录的访问时按事件内的顺序翻页。档案移出后仍可查编号；翻看审计本身不产生新的资料访问。 */
export async function auditPeople(
	id: number,
	page: unknown,
): Promise<AuditPeople | null> {
	return withReadSnapshot("all", async (client) => {
		const head = (
			await client.query<{ action: AuditAction; total: number }>(
				"select action, cardinality(person_ids) as total from audit_event where id=$1 and person_ids is not null",
				[id],
			)
		).rows[0];
		if (!head) return null;
		const at = pageAt(head.total, page);
		const { rows } = await client.query<AuditPerson>(
			`select p.id as "personId",e.name,e.emp_id as "empId" from audit_event a
			cross join lateral unnest(a.person_ids[$2:$3]) with ordinality as p(id,n)
			left join person_card e on e.person_id=p.id where a.id=$1 order by p.n`,
			[id, at.offset + 1, at.offset + at.limit],
		);
		return { action: head.action, people: tablePage(rows, head.total, at) };
	});
}
