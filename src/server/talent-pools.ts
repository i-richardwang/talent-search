import "@tanstack/react-start/server-only";
import { prunePhrases } from "#/corpus/phrases";
import { corpusTransaction } from "#/corpus/session";
import { pool } from "#/db";
import { CAN_OPERATE_POOL, CAN_READ_POOL } from "#/db/pool-access";
import { asReader, authorizedPool, withReadSnapshot } from "#/db/snapshot";
import { TOUCH_ORDER } from "#/db/touch-order";
import { orgPathOf } from "#/lib/org";
import { listQueryText, pageAt, tablePage } from "#/lib/paging";
import { escapeLike } from "#/lib/sql";
import {
	DEFAULT_POOL_ID,
	type PoolFilters,
	selectTalentPool,
} from "#/lib/talent-pool";
import { recordPeople } from "./audit";
import { dueFor, FALLBACK_TOUCH_AUTHOR, followDateFilter } from "./follow-ups";

export async function ensureDefaultPool() {
	await pool.query(
		"insert into talent_pool(id,name) values($1,'外部人才池') on conflict(id) do nothing",
		[DEFAULT_POOL_ID],
	);
}

export async function removeMember(
	user: string,
	poolId: string,
	personId: string,
) {
	await corpusTransaction(async (c) => {
		await authorizedPool(c, user, poolId);
		const allowed = await c.query(
			`select 1 from pool_member m join auth_user u on u.id=$3 and u.banned is not true
 where m.pool_id=$1 and m.person_id=$2 and (m.added_by=u.id or u.role='admin') for share of u`,
			[poolId, personId, user],
		);
		if (!allowed.rowCount)
			throw new Error("只有成员录入者或管理员可以移出该成员");
		await c.query(
			"delete from profile_source where person_id=$1 and pool_id=$2",
			[personId, poolId],
		);
		await c.query("delete from pool_member where person_id=$1 and pool_id=$2", [
			personId,
			poolId,
		]);
		await c.query(
			"delete from person_identity where person_id=$1 and origin=$2",
			[personId, poolId],
		);
		await c.query(
			"delete from person_education where person_id=$1 and origin=$2",
			[personId, poolId],
		);
		await c.query(
			"delete from experience e where person_id=$1 and not exists(select from profile_experience pe where pe.experience_id=e.id)",
			[personId],
		);
		await c.query(
			"delete from person where person_id=$1 and not exists(select from employment where person_id=$1) and not exists(select from profile_source where person_id=$1) and not exists(select from pool_member where person_id=$1)",
			[personId],
		);
		await prunePhrases(c);
		await recordPeople(c, {
			action: "talent-remove",
			userId: user,
			personIds: [personId],
		});
	});
}

export async function setTalentPool(
	user: string,
	input: { id?: string; name: string; org: string | null },
) {
	const org = input.org === null ? null : orgPathOf(input.org);
	if (!input.name.trim() || org === "")
		throw new Error("请输入池名和有效的部门路径");
	await corpusTransaction(async (c) => {
		const admin = await c.query(
			"select id from auth_user where id=$1 and role='admin' and banned is not true for share",
			[user],
		);
		if (!admin.rowCount) throw new Error("仅管理员可以调整人才池");
		if (input.id) await authorizedPool(c, user, input.id);
		if (org) {
			const exists = await c.query(
				`select 1 from employment e, account_scope s where s.user_id=$2 and
				starts_with(e.cur_dept_path||'>',$1||'>') and starts_with($1||'>',s.org_path||'>') limit 1`,
				[org, user],
			);
			if (!exists.rowCount) throw new Error("请选择权限范围内的组织");
		}
		if (input.id)
			await c.query(
				"update talent_pool set name=$2,visibility=$3,org_path=$4 where id=$1",
				[input.id, input.name.trim(), org ? "org" : "public", org],
			);
		else
			await c.query(
				"insert into talent_pool(name,visibility,org_path,created_by) values($1,$2,$3,$4)",
				[input.name.trim(), org ? "org" : "public", org, user],
			);
	});
}

export type PoolSummary = {
	id: string;
	name: string;
	org_path: string | null;
	created: string;
	creator: string;
	members: number;
};

export async function poolTodos(user: string, today?: string) {
	return withReadSnapshot({ account: user }, async (c) => {
		const { rows } = await c.query<{ follow: number; imports: number }>(
			`select
 (select count(*)::int from person_card p ${FALLBACK_TOUCH_AUTHOR} cross join (select coalesce($2::date,current_date) as today) calendar where ${dueFor("$1", "calendar.today")}) as follow,
 (select count(*)::int from resume_import where status in ('review','failed')) as imports
 from auth_user u where u.id = $1 and u.banned is not true and ${CAN_OPERATE_POOL}`,
			[user, today ?? null],
		);
		return rows[0] ?? null;
	});
}
export async function listPoolOptions(user: string) {
	return withReadSnapshot(
		{ account: user },
		async (c) =>
			(
				await c.query<{ id: string; name: string }>(
					"select id,name from talent_pool order by name",
				)
			).rows,
	);
}
export async function joinPool(user: string, poolId: string, people: string[]) {
	return corpusTransaction(async (c) => {
		await authorizedPool(c, user, poolId);
		const requested = [...new Set(people)];
		const { rows: sources } = await asReader(c, user, () =>
			c.query<{ id: string; person_id: string }>(
				`select distinct on (s.person_id) s.id,s.person_id from profile_source s join pool_member m using(pool_id,person_id)
 where s.person_id=any($1) and not exists(select from visible_employment where person_id=s.person_id)
 order by s.person_id,s.captured_at desc,s.seq desc`,
				[requested],
			),
		);
		const ids = sources.map((s) => s.id);
		const { rows: added } = await c.query<{ person_id: string }>(
			`insert into pool_member(pool_id,person_id,added_by,contacts)
 select $1,s.person_id,$2,m.contacts from profile_source s join pool_member m using(pool_id,person_id)
 where s.id=any($3) on conflict do nothing returning person_id`,
			[poolId, user, ids],
		);
		if (added.length) {
			const members = added.map((row) => row.person_id);
			const args = [poolId, ids, members];
			await c.query(
				`with copies as (
 insert into profile_source(person_id,source_kind,pool_id,resume_file_id,filename,created_by,captured_at,parsed,recruitment)
 select person_id,source_kind,$1,resume_file_id,filename,created_by,captured_at,parsed,recruitment
 from profile_source where id=any($2) and person_id=any($3) returning id,person_id)
 insert into profile_experience(profile_id,person_id,experience_id)
 select copies.id,pe.person_id,pe.experience_id from copies join profile_experience pe using(person_id)
 where pe.profile_id=any($2)`,
				args,
			);
			await c.query(
				`insert into person_identity(person_id,kind,value,origin)
 select i.person_id,i.kind,i.value,$1 from person_identity i join profile_source s on s.pool_id=i.origin and s.person_id=i.person_id
 where s.id=any($2) and s.person_id=any($3) on conflict do nothing`,
				args,
			);
			await c.query(
				`insert into person_education(person_id,origin,school,major,education_level,education_rank,school_tier,overseas_educated,start_date,end_date,graduation_year)
 select e.person_id,$1,e.school,e.major,e.education_level,e.education_rank,e.school_tier,e.overseas_educated,e.start_date,e.end_date,e.graduation_year
 from person_education e join profile_source s on s.pool_id=e.origin and s.person_id=e.person_id
 where s.id=any($2) and s.person_id=any($3)`,
				args,
			);
			await recordPeople(c, {
				action: "talent-link",
				userId: user,
				personIds: members,
			});
		}
		return {
			added: added.length,
			existing: ids.length - added.length,
			skipped: requested.length - ids.length,
		};
	});
}
export async function poolBoard(
	user: string,
	query: PoolFilters & {
		pool?: string;
		today?: string;
		tab: "members" | "imports";
		page: number;
		q?: string;
	},
) {
	const q = listQueryText(query.q);
	const pattern = q ? `%${escapeLike(q)}%` : null;
	return withReadSnapshot({ account: user }, async (c) => {
		const access = await c.query(
			`select 1 from auth_user u where u.id = $1 and u.banned is not true and ${CAN_READ_POOL} and (($2 = 'members' and not $3::boolean) or ${CAN_OPERATE_POOL})`,
			[user, query.tab, Boolean(query.owner === "mine" || query.pendingOnly)],
		);
		if (!access.rowCount) throw new Error("无权查看此人才池视图");
		const pools = (
			await c.query<PoolSummary>(
				`select p.id,p.name,p.org_path,to_char(p.created_at,'YYYY-MM-DD') as created,coalesce(u.name,'系统') as creator,
 (select count(*)::int from pool_member m join person_card pc using(person_id) where m.pool_id=p.id) as members
 from talent_pool p left join auth_user u on u.id=p.created_by order by p.name`,
			)
		).rows;
		const {
			rows: [countsRow],
		} = await c.query<{ totalMembers: number; pendingImports: number }>(
			`select
 (select count(*)::int from person_card p where exists(select from pool_member m where m.person_id=p.person_id)) as "totalMembers",
 (select count(*)::int from resume_import where status in ('review','failed')) as "pendingImports"`,
		);
		const counts = countsRow ?? { totalMembers: 0, pendingImports: 0 };
		const poolId = query.all
			? null
			: (selectTalentPool(pools, query.pool)?.id ?? null);
		const poolScope =
			"exists(select from pool_member m where m.person_id=p.person_id and ($1::text is null or m.pool_id=$1))";
		const { rows: owners } = await c.query<{
			id: string;
			name: string;
			count: number;
		}>(
			`select p.owner_id as id,p.owner_name as name,count(*)::int as count from person_card p
 where ${poolScope} and p.owner_id is not null group by p.owner_id,p.owner_name order by name,id`,
			[poolId],
		);
		const board = { counts, pools, owners, q, selected: poolId };
		if (query.tab === "members") {
			const ownerFilter = query.owner ?? null;
			const membersFrom = `from person_card p
 cross join (select coalesce($6::date,current_date) as today) calendar
 left join lateral (
   select t.notes from person_touch t where t.person_id=p.person_id and t.notes<>''
   order by ${TOUCH_ORDER} limit 1
 ) last on p.talent_type='外部候选人'
 where ${poolScope}
 and ($7::text is null
   or ($7 = 'mine' and p.owner_id = $3)
   or ($7 = 'unassigned' and p.talent_type = '外部候选人' and p.owner_id is null)
   or ($7 not in ('mine', 'unassigned') and p.owner_id = $7))
 and ($4::text is null or p.touch_intent=$4)
 and ${followDateFilter("$5", "calendar.today")}
 and ($2::text is null or p.name ilike $2 or p.recent_company ilike $2 or
 p.recent_title ilike $2 or p.touch_intent ilike $2 or p.owner_name ilike $2 or last.notes ilike $2)`;
			const args = [
				poolId,
				pattern,
				user,
				query.intent ?? null,
				query.follow ?? null,
				query.today ?? null,
				ownerFilter,
			];
			const count = await c.query<{ n: number }>(
				`select count(*)::int as n ${membersFrom}`,
				args,
			);
			const sort =
				query.sort === "recent"
					? "p.last_touched_at desc nulls last,"
					: query.sort === "name"
						? ""
						: "p.next_follow_up_at asc nulls last,";
			const total = count.rows[0]?.n ?? 0;
			const at = pageAt(total, query.page);
			const { rows } = await c.query<{
				personId: string;
				name: string;
				company: string;
				title: string;
				talentType: string;
				ownerId: string | null;
				ownerName: string;
				ownerProtected: boolean;
				lastTouchedAt: string | null;
				touchIntent: string;
				nextFollowUpAt: string | null;
				latestNotes: string;
			}>(
				`select p.person_id as "personId",p.name,p.talent_type as "talentType",p.recent_company as company,p.recent_title as title,
	p.owner_id as "ownerId",p.owner_name as "ownerName",p.owner_protected as "ownerProtected",
	p.last_touched_at::text as "lastTouchedAt",p.touch_intent as "touchIntent",
	p.next_follow_up_at::text as "nextFollowUpAt",coalesce(last.notes,'') as "latestNotes"
 ${membersFrom} order by ${sort} p.name,p.person_id limit $8 offset $9`,
				[...args, at.limit, at.offset],
			);
			return {
				...board,
				list: {
					tab: "members" as const,
					table: tablePage(rows, total, at),
				},
			};
		}
		const args = [poolId, pattern];
		const importsFrom = `from resume_import where ($1::text is null or pool_id=$1)
 and ($2::text is null or filename ilike $2 or message ilike $2) ${query.pendingOnly ? "and status in ('review','failed')" : ""}`;
		const {
			rows: [importSummary],
		} = await c.query<{ total: number; active: boolean }>(
			`select (select count(*)::int ${importsFrom}) as total,
				exists(select from resume_import where ($1::text is null or pool_id=$1) and status in ('queued','processing')) as active`,
			[poolId, pattern],
		);
		const total = importSummary?.total ?? 0;
		const at = pageAt(total, query.page);
		const tasks = (
			await c.query<{
				id: string;
				filename: string;
				status: string;
				message: string;
				person_id: string | null;
			}>(
				`select id,filename,status,message,person_id ${importsFrom} order by created_at desc,id limit $3 offset $4`,
				[...args, at.limit, at.offset],
			)
		).rows;
		return {
			...board,
			list: {
				tab: "imports" as const,
				hasActiveImports: importSummary?.active ?? false,
				table: tablePage(tasks, total, at),
			},
		};
	});
}
