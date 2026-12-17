import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import {
	ACCESS_ACTIONS,
	type AccountAction,
	type AuditAction,
	type AuditView,
	type PEOPLE_ACTIONS,
	type RetiredAccessAction,
} from "#/kernel/audit";
import { pageAt, type TablePage, tablePage } from "#/kernel/paging";
import { escapeLike } from "#/kernel/sql";
import type { db } from "#/platform/db";
import { auditEvent } from "#/platform/db/schema";
import { withAuditSnapshot } from "#/platform/db/snapshot";

type Store = Pick<typeof db, "insert">;
type WritablePeopleAction = Exclude<
	(typeof PEOPLE_ACTIONS)[number],
	RetiredAccessAction
>;
type PeopleEvent = { personIds: readonly string[] } & (
	| { action: "derive-read"; userId?: never }
	| { action: Exclude<WritablePeopleAction, "derive-read">; userId: string }
);

export async function recordSearch(store: Store, userId: string, text: string) {
	await store.insert(auditEvent).values({ userId, action: "search", text });
}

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

/** 一批运营写入合记一条：涉及人员去重，没有涉及人员时只记摘要。 */
export async function recordWorkspaceOp(
	client: Pick<PoolClient, "query">,
	userId: string,
	text: string,
	personIds: readonly string[],
) {
	const people = [...new Set(personIds)];
	await client.query(
		"insert into audit_event(action,user_id,text,person_ids) values('workspace-op',$1,$2,$3)",
		[userId, text, people.length ? people : null],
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
	return withAuditSnapshot(async (client) => {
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

/** 复查审计本身不追加新的访问审计，避免递归记录。 */
export async function auditPeople(
	id: number,
	page: unknown,
): Promise<AuditPeople | null> {
	return withAuditSnapshot(async (client) => {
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
