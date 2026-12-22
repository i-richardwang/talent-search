import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import type { AuditPeople, AuditRow } from "#/kernel/audit";
import {
	ACCESS_ACTIONS,
	type AccountAction,
	type AuditAction,
	type AuditChannel,
	type AuditOrigin,
	type AuditResource,
	type AuditView,
	type PEOPLE_ACTIONS,
	type ResourceViewAction,
	type RetiredAccessAction,
	type TaskAction,
} from "#/kernel/audit";
import { pageAt, type TablePage, tablePage } from "#/kernel/paging";
import { escapeLike } from "#/kernel/sql";
import type { Actor } from "#/platform/auth/access";
import type { db } from "#/platform/db";
import { auditEvent } from "#/platform/db/schema";
import { withAuditSnapshot } from "#/platform/db/snapshot";

type Store = Pick<typeof db, "insert">;
type Client = Pick<PoolClient, "query">;
type WritablePeopleAction = Exclude<
	(typeof PEOPLE_ACTIONS)[number],
	RetiredAccessAction
>;

export function originOf(
	actor: Pick<Actor, "auth">,
	channel: Exclude<AuditChannel, "system">,
): AuditOrigin {
	return {
		channel,
		tokenId: actor.auth.kind === "token" ? actor.auth.tokenId : null,
	};
}

type PeopleEvent = { personIds: readonly string[] } & (
	| { action: "derive-read"; userId?: never; origin?: never }
	| {
			action: Exclude<WritablePeopleAction, "derive-read">;
			userId: string;
			origin: AuditOrigin;
	  }
);

export async function recordSearch(
	store: Store,
	userId: string,
	text: string,
	{ channel, tokenId }: AuditOrigin,
) {
	await store.insert(auditEvent).values({
		userId,
		action: "search",
		text,
		channel,
		tokenId,
	});
}

export async function recordPeople(
	client: Client,
	{ action, userId, personIds, origin }: PeopleEvent,
) {
	if (!personIds.length) return;
	await client.query(
		"insert into audit_event(action,user_id,person_ids,channel,token_id) values($1,$2,$3,$4,$5)",
		[
			action,
			userId,
			[...new Set(personIds)],
			origin?.channel ?? null,
			origin?.tokenId ?? null,
		],
	);
}

/**
 * 查看单份资源：同一账号同一天对同一份资源只留一条，预取与刷新不重复记。
 * 写不进去照样抛错，调用方不得在审计失败后返回资源。
 */
export async function recordView(
	client: Client,
	{
		userId,
		action,
		resource,
		personIds,
		origin,
	}: {
		userId: string;
		action: ResourceViewAction;
		resource: { type: AuditResource; id: string };
		personIds: readonly string[];
		origin: AuditOrigin;
	},
) {
	await client.query(
		`insert into audit_event(action,user_id,person_ids,channel,token_id,resource_type,resource_id,access_day)
		 values($1,$2,$3,$4,$5,$6,$7,current_date)
		 on conflict (user_id,action,resource_type,resource_id,access_day)
		 where user_id is not null and resource_id is not null and access_day is not null do nothing`,
		[
			action,
			userId,
			personIds.length ? [...new Set(personIds)] : null,
			origin.channel,
			origin.tokenId,
			resource.type,
			resource.id,
		],
	);
}

/** 一批运营写入合记一条：涉及人员去重，没有涉及人员时只记摘要。须与业务写入在同一个事务里。 */
export async function recordWorkspaceOp(
	client: Client,
	{
		userId,
		text,
		personIds,
		origin,
	}: {
		userId: string;
		text: string;
		personIds: readonly string[];
		origin: AuditOrigin;
	},
) {
	const people = [...new Set(personIds)];
	await client.query(
		"insert into audit_event(action,user_id,text,person_ids,channel,token_id) values('workspace-op',$1,$2,$3,$4,$5)",
		[
			userId,
			text,
			people.length ? people : null,
			origin.channel,
			origin.tokenId,
		],
	);
}

/** 后台任务的请求与自动解析的开关；返回事件编号，任务凭它记下是谁发起的。 */
export async function recordTaskEvent(
	store: Store,
	{
		userId,
		action,
		origin: { channel, tokenId },
	}: { userId: string; action: TaskAction; origin: AuditOrigin },
): Promise<number> {
	const [event] = await store
		.insert(auditEvent)
		.values({ userId, action, channel, tokenId })
		.returning({ id: auditEvent.id });
	if (!event) throw new Error("未能记录任务操作");
	return event.id;
}

/** 命令行维护没有登录账号：userId 为空、入口是 SYSTEM_ORIGIN。 */
export async function recordAccount(
	store: Store,
	{
		userId,
		action,
		accountId,
		text,
		origin: { channel, tokenId },
	}: {
		userId: string | null;
		action: AccountAction;
		accountId: string;
		text?: string;
		origin: AuditOrigin;
	},
) {
	await store.insert(auditEvent).values({
		userId,
		action,
		accountId,
		text,
		channel,
		tokenId,
	});
}

/** 没有登录账号的两类记录：命令行维护账号，其余是外部解析服务领取经历。 */
const ACTOR_NAME =
	"coalesce(u.name, case when a.channel='system' then '命令行维护' else '外部解析服务' end)";

export async function listAudit(
	needle: string,
	page: unknown,
	view: AuditView = "operations",
): Promise<TablePage<AuditRow>> {
	const params: unknown[] = [];
	const filter =
		view === "operations"
			? "(a.user_id is not null or a.channel = 'system')"
			: "a.action = any($1::text[])";
	if (view === "access") params.push(ACCESS_ACTIONS);
	let match = "";
	if (needle.trim()) {
		params.push(`%${escapeLike(needle.trim())}%`);
		const pattern = `$${params.length}`;
		match = `and (u.username ilike ${pattern} or ${ACTOR_NAME} ilike ${pattern}
			or t.username ilike ${pattern} or t.name ilike ${pattern} or a.text ilike ${pattern} or k.prefix ilike ${pattern}
			or a.person_ids && array(select person_id from person_card where name ilike ${pattern} or emp_id ilike ${pattern})
			or exists (select from unnest(a.person_ids) id where id ilike ${pattern}))`;
	}
	const from = `from audit_event a left join auth_user u on u.id=a.user_id
		left join auth_user t on t.id=a.account_id left join api_token k on k.id=a.token_id
		where ${filter} ${match}`;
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
				coalesce(u.username,'') as username, ${ACTOR_NAME} as name, a.action,
				a.channel, k.prefix as "tokenPrefix",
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
		const { rows } = await client.query<AuditPeople["people"]["rows"][number]>(
			`select p.id as "personId",e.name,e.emp_id as "empId" from audit_event a
			cross join lateral unnest(a.person_ids[$2:$3]) with ordinality as p(id,n)
			left join person_card e on e.person_id=p.id where a.id=$1 order by p.n`,
			[id, at.offset + 1, at.offset + at.limit],
		);
		return { action: head.action, people: tablePage(rows, head.total, at) };
	});
}
