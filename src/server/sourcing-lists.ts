import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { pool } from "#/db";
import {
	asReader,
	type DbExecutor,
	withCorpusSnapshot,
	withReadSnapshot,
} from "#/db/snapshot";
import { EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { localDate } from "#/lib/format";
import { ORG_SEPARATOR, orgPathOf } from "#/lib/org";
import { pageAt, tablePage } from "#/lib/paging";
import {
	type ListMutation,
	type ListStatus,
	type ListVisibility,
	listMutation,
	type MemberFilter,
	type MemberStage,
} from "#/lib/sourcing-list";
import { escapeLike } from "#/lib/sql";
import { isOwnerProtected } from "#/lib/talent-pool";
import { matchPerson } from "#/search/execute";
import { labelsInSentence } from "#/search/query";
import { activeConditions, queryOfSpec, type SearchSpec } from "#/search/spec";
import { recordExport } from "./export";

const BOARD_LIMIT = 200;
const HOME_LIST_COUNT = 4;

async function resolveVisibility(
	c: PoolClient,
	user: string,
	inputVisibility: ListVisibility | undefined,
	inputOrgPath: string | null | undefined,
	current?: { visibility: ListVisibility; org_path: string | null },
): Promise<{ visibility: ListVisibility; orgPath: string | null }> {
	if (current && inputVisibility === undefined && inputOrgPath === undefined)
		return { visibility: current.visibility, orgPath: current.org_path };
	if (inputVisibility === undefined && inputOrgPath !== undefined) {
		if (inputOrgPath === null) return { visibility: "private", orgPath: null };
		throw new Error("请明确指定可见范围");
	}
	const visibility: ListVisibility = inputVisibility ?? "private";
	if (visibility === "private") {
		if (
			inputOrgPath !== undefined &&
			inputOrgPath !== null &&
			inputOrgPath.trim() !== ""
		)
			throw new Error("私有清单不能指定共享组织");
		return { visibility: "private", orgPath: null };
	}
	const org = inputOrgPath ? orgPathOf(inputOrgPath) : "";
	if (!org) throw new Error("请选择共享组织");
	const allowed = await c.query(
		"select 1 from account_scope s where s.user_id=$2 and starts_with($1 || $3, s.org_path || $3) limit 1",
		[org, user, ORG_SEPARATOR],
	);
	if (!allowed.rowCount) throw new Error("请选择权限范围内的组织");
	return { visibility: "org", orgPath: org };
}

async function addVisible(
	c: PoolClient,
	user: string,
	list: string,
	people: string[],
) {
	const ids = [...new Set(people)];
	const visible = await asReader(c, user, () =>
		c.query<{ person_id: string }>(
			"select person_id from person_card where person_id=any($1)",
			[ids],
		),
	);
	const { rowCount } = await c.query(
		"insert into sourcing_list_member(list_id,person_id) select $1,unnest($2::text[]) on conflict do nothing",
		[list, visible.rows.map((p) => p.person_id)],
	);
	const added = rowCount ?? 0;
	return {
		added,
		existing: visible.rows.length - added,
		skipped: ids.length - visible.rows.length,
	};
}

export async function changeList(user: string, input: ListMutation) {
	const data = listMutation.parse(input);
	const c = await pool.connect();
	let discard = true;
	try {
		await c.query("begin");
		const actor = await c.query<{
			role: string | null;
			external_pool_access: string;
		}>(
			"select role,external_pool_access from auth_user where id=$1 and banned is not true for share",
			[user],
		);
		if (!actor.rowCount) throw new Error("账号不可用");

		const list = data.action === "create" ? randomUUID() : data.list;
		let lockedMeta:
			| {
					status: ListStatus;
					visibility: ListVisibility;
					org_path: string | null;
			  }
			| undefined;

		if (
			data.action === "edit" ||
			data.action === "link" ||
			data.action === "status" ||
			data.action === "delete"
		) {
			const locked = await c.query<{
				status: ListStatus;
				visibility: ListVisibility;
				org_path: string | null;
			}>(
				"select status, visibility, org_path from sourcing_list where id=$1 and owner_id=$2 for update",
				[list, user],
			);
			if (!locked.rows.length) throw new Error("找不到这份清单");
			lockedMeta = locked.rows[0];
		} else if (data.action !== "create") {
			const locked = await c.query<{ status: ListStatus; owner_id: string }>(
				"select status,owner_id from sourcing_list where id=$1 for update",
				[list],
			);
			if (!locked.rows.length) throw new Error("找不到这份清单");
			const visibleList = await asReader(c, user, () =>
				c.query("select 1 from sourcing_list where id=$1", [list]),
			);
			if (!visibleList.rowCount) throw new Error("找不到这份清单");
			if (
				locked.rows[0]?.owner_id !== user &&
				actor.rows[0]?.role !== "admin"
			) {
				if (data.action === "remove")
					throw new Error("仅清单创建人或管理员可移出成员");
				if (actor.rows[0]?.external_pool_access === "read")
					throw new Error("只读账号无法修改共享清单成员");
			}
			if (locked.rows[0]?.status !== "active") throw new Error("请先恢复清单");
		}

		if ("root" in data && data.root) {
			const root = await c.query(
				"select id from search_turn where id=$1 and root_turn_id=id and owner_id=$2 for key share",
				[data.root, user],
			);
			if (!root.rowCount) throw new Error("找不到这次搜索");
		}

		let counts = { added: 0, existing: 0, skipped: 0 };
		switch (data.action) {
			case "create": {
				const scope = await resolveVisibility(
					c,
					user,
					data.visibility,
					data.orgPath,
				);
				await c.query(
					"insert into sourcing_list(id,owner_id,name,brief,visibility,org_path,search_root_id) values($1,$2,$3,$4,$5,$6,$7)",
					[
						list,
						user,
						data.name,
						data.brief,
						scope.visibility,
						scope.orgPath,
						data.root,
					],
				);
				if (data.people.length)
					counts = await addVisible(c, user, list, data.people);
				break;
			}
			case "edit": {
				const scope = await resolveVisibility(
					c,
					user,
					data.visibility,
					data.orgPath,
					lockedMeta,
				);
				await c.query(
					"update sourcing_list set name=$2,brief=$3,search_root_id=$4,visibility=$5,org_path=$6 where id=$1",
					[
						list,
						data.name,
						data.brief,
						data.root,
						scope.visibility,
						scope.orgPath,
					],
				);
				break;
			}
			case "link":
				await c.query(
					"update sourcing_list set search_root_id=$2 where id=$1",
					[list, data.root],
				);
				break;
			case "status":
				await c.query("update sourcing_list set status=$2 where id=$1", [
					list,
					data.status,
				]);
				break;
			case "delete":
				await c.query("delete from sourcing_list where id=$1", [list]);
				break;
			case "add":
				counts = await addVisible(c, user, list, data.people);
				break;
			case "stage":
			case "note":
			case "remove": {
				const visible = await asReader(c, user, () =>
					c.query(
						"select 1 from sourcing_list_member where list_id=$1 and person_id=$2",
						[list, data.person],
					),
				);
				if (!visible.rowCount) throw new Error("找不到这位清单成员");
				if (data.action === "stage")
					await c.query(
						"update sourcing_list_member set stage=$3, updated_by=$4, updated_at=now() where list_id=$1 and person_id=$2",
						[list, data.person, data.stage, user],
					);
				else if (data.action === "note")
					await c.query(
						"update sourcing_list_member set note=$3, updated_by=$4, updated_at=now() where list_id=$1 and person_id=$2",
						[list, data.person, data.note, user],
					);
				else
					await c.query(
						"delete from sourcing_list_member where list_id=$1 and person_id=$2",
						[list, data.person],
					);
				break;
			}
		}
		if (data.action !== "create" && data.action !== "delete")
			await c.query("update sourcing_list set updated_at=now() where id=$1", [
				list,
			]);
		await c.query("commit");
		discard = false;
		return { list, ...counts };
	} catch (error) {
		await c.query("rollback");
		discard = false;
		throw error;
	} finally {
		c.release(discard);
	}
}

type Linked = {
	id: string;
	name: string;
	root: string | null;
	turn: string | null;
	title: string | null;
	spec: SearchSpec | null;
};
// 链头给出需求名称，链尾用于导航，最近一次提交给出匹配条件。
const searchTails = `select t.id, t.root_turn_id, t.owner_id, t.created_at, root.raw_text, latest.spec
 from search_turn t join search_turn root on root.id = t.root_turn_id
 left join lateral (select s.spec from search_turn s where s.root_turn_id = root.id and s.spec is not null
 order by s.created_at desc, s.id desc limit 1) latest on true
 where not exists (select from search_turn child where child.parent_turn_id = t.id)`;
const linked = `from sourcing_list l
 left join (${searchTails}) tail on tail.root_turn_id = l.search_root_id and tail.owner_id = l.owner_id`;
const columns =
	"l.id, l.name, l.search_root_id as root, tail.raw_text as title, tail.id as turn, tail.spec";

type RawListRow = Linked & {
	canEditMembers: boolean;
	canRemoveMembers: boolean;
	brief: string;
	status: ListStatus;
	visibility: ListVisibility;
	orgPath: string | null;
	ownerName: string;
	isOwner: boolean;
	members: number;
	dueFollow: number;
	s0: number;
	s1: number;
	s2: number;
	s3: number;
};

async function readLists(
	c: PoolClient,
	user: string,
	{
		id,
		status,
		limit,
		today,
	}: { id?: string; status?: ListStatus; limit?: number; today?: string } = {},
) {
	const result = await c.query<RawListRow>(
		`select l.id, l.name, l.brief, l.status, l.visibility, l.org_path as "orgPath",
 owner.name as "ownerName",
 (l.owner_id = $1) as "isOwner",
 (l.status='active' and (l.owner_id=$1 or viewer.role='admin' or viewer.external_pool_access<>'read')) is true as "canEditMembers",
 (l.status='active' and (l.owner_id=$1 or viewer.role='admin')) is true as "canRemoveMembers",
 case when l.owner_id = $1 then l.search_root_id else null end as root,
 case when l.owner_id = $1 then tail.raw_text else null end as title,
 case when l.owner_id = $1 then tail.id else null end as turn,
 tail.spec,
 coalesce(stats.members, 0) as members,
 coalesce(stats."dueFollow", 0) as "dueFollow",
 coalesce(stats.s0, 0) as s0,
 coalesce(stats.s1, 0) as s1,
 coalesce(stats.s2, 0) as s2,
 coalesce(stats.s3, 0) as s3
 from sourcing_list l
 join auth_user owner on owner.id = l.owner_id
 join auth_user viewer on viewer.id=$1 and viewer.banned is not true
 left join (${searchTails}) tail on tail.root_turn_id = l.search_root_id and tail.owner_id = l.owner_id
 left join lateral (
   select
     count(*)::int as members,
     count(*) filter (where p.touch_intent <> '' and p.next_follow_up_at is not null and p.next_follow_up_at <= coalesce($5::date, current_date))::int as "dueFollow",
     count(*) filter (where m.stage = '待评估')::int as s0,
     count(*) filter (where m.stage = '跟进中')::int as s1,
     count(*) filter (where m.stage = '已推进')::int as s2,
     count(*) filter (where m.stage = '暂不考虑')::int as s3
   from sourcing_list_member m
   join person_card p using (person_id)
   where m.list_id = l.id
 ) stats on true
 where ($2::text is null or l.id = $2) and ($3::text is null or l.status = $3)
 order by ${limit !== undefined ? "(l.owner_id = $1) desc," : ""} l.updated_at desc, l.created_at desc, l.id limit $4`,
		[user, id ?? null, status ?? null, limit ?? null, today ?? null],
	);
	return result.rows.map(({ spec, title, s0, s1, s2, s3, ...row }) => {
		const stageCounts: Record<MemberStage, number> = {
			待评估: s0,
			跟进中: s1,
			已推进: s2,
			暂不考虑: s3,
		};
		const conditions = activeConditions(spec);
		return {
			...row,
			inProgress: s1,
			advanced: s2,
			criteriaLabels: conditions.map((c) => c.label),
			stageCounts,
			title: row.isOwner
				? title || labelsInSentence(conditions) || "搜索条件"
				: "",
			hasConditions: row.isOwner && conditions.length > 0,
		};
	});
}
export function listLists(user: string, today?: string) {
	return withReadSnapshot({ account: user }, (c) =>
		readLists(c, user, { today }),
	);
}

export function homeLists(user: string, today?: string) {
	return withReadSnapshot({ account: user }, async (c) => {
		const lists = await readLists(c, user, {
			status: "active",
			limit: HOME_LIST_COUNT,
			today,
		});
		return lists.map(
			({
				id,
				name,
				brief,
				title,
				root,
				criteriaLabels,
				members,
				inProgress,
				advanced,
				dueFollow,
				stageCounts,
				visibility,
				orgPath,
				ownerName,
				isOwner,
			}) => ({
				id,
				name,
				description: brief || (root ? title : criteriaLabels.join(" · ")),
				members,
				inProgress,
				advanced,
				dueFollow,
				stageCounts,
				visibility,
				orgPath,
				ownerName,
				isOwner,
			}),
		);
	});
}
export function linkedLists(user: string, root: string) {
	return withReadSnapshot(
		{ account: user },
		async (c) =>
			(
				await c.query<{ id: string; name: string }>(
					"select id,name from sourcing_list where owner_id=$1 and search_root_id=$2 and status='active' order by updated_at desc,id",
					[user, root],
				)
			).rows,
	);
}
export async function searchChoices(user: string) {
	return withReadSnapshot({ account: user }, async (c) =>
		(
			await c.query<{
				id: string;
				title: string | null;
				spec: SearchSpec | null;
			}>(
				`select root_turn_id as id, raw_text as title, spec from (${searchTails}) tail
 where owner_id = $1 order by created_at desc, id limit 20`,
				[user],
			)
		).rows.map((r) => ({
			id: r.id,
			title:
				r.title || labelsInSentence(activeConditions(r.spec)) || "搜索条件",
		})),
	);
}

type Member = {
	personId: string;
	empId: string | null;
	accessKey: string;
	name: string;
	dept: string;
	title: string;
	level: string;
	talentType: string;
	recentCompany: string;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
	intent: string;
	touched: string | null;
	follow: string | null;
	stage: MemberStage;
	note: string;
	updatedByName: string;
	added: string;
};
type RawMember = Omit<Member, "ownerProtected"> & {
	ownerActive: boolean;
	ownerAssignedAt: Date | null;
};
function readMembers(
	c: PoolClient,
	user: string,
	list: string,
	filter: MemberFilter,
) {
	const today = filter.today ?? localDate(new Date());
	const from = `from sourcing_list_member m
 join sourcing_list l on l.id = m.list_id join person_card p using (person_id)
 left join auth_user editor on editor.id=m.updated_by
 cross join (select coalesce($6::date, current_date) as today) calendar
 where l.id = $1 and ($2::text is null or p.talent_type = $2)
 and ($4::text is null or p.touch_intent = $4)
 and ($7::text is null or m.stage = $7)
 and ($9::text is null
  or ($9 = 'mine' and p.owner_id = $8)
  or ($9 = 'unassigned' and p.talent_type = '外部候选人' and p.owner_id is null)
  or ($9 not in ('mine', 'unassigned') and p.owner_id = $9))
 and ($5::text is null
  or $5 = 'due' and p.touch_intent <> '' and p.next_follow_up_at is not null and p.next_follow_up_at <= calendar.today
  or $5 = 'week' and p.touch_intent <> '' and p.next_follow_up_at between calendar.today and calendar.today + 7
  or $5 = 'unset' and p.touch_intent <> '' and p.next_follow_up_at is null)
 and concat_ws(' ', p.name, p.cur_dept_path, p.recent_company, p.owner_name, m.note) ilike $3`;
	const args = [
		list,
		filter.type ?? null,
		`%${escapeLike(filter.q)}%`,
		filter.intent ?? null,
		filter.follow ?? null,
		filter.today ?? null,
		filter.stage ?? null,
		user,
		filter.owner ?? null,
	];
	const order =
		filter.sort === "follow"
			? "p.next_follow_up_at asc nulls last, m.added_at desc, m.person_id"
			: filter.sort === "recent"
				? "p.last_touched_at desc nulls last, m.added_at desc, m.person_id"
				: "m.added_at desc, m.person_id";
	return {
		count: async () =>
			(await c.query<{ n: number }>(`select count(*)::int as n ${from}`, args))
				.rows[0]?.n ?? 0,
		rows: async (at?: { limit: number; offset: number }): Promise<Member[]> =>
			(
				await c.query<RawMember>(
					`select p.person_id as "personId",p.emp_id as "empId",p.access_key as "accessKey",p.name,p.cur_dept as dept,coalesce(nullif(p.cur_title,''),p.recent_title) as title,p.cur_level as level,p.talent_type as "talentType",p.recent_company as "recentCompany",p.owner_id as "ownerId",p.owner_name as "ownerName",p.owner_active as "ownerActive",p.owner_assigned_at as "ownerAssignedAt",p.touch_intent as intent,p.last_touched_at::text as touched,p.next_follow_up_at::text as follow,m.stage,m.note,coalesce(editor.name,'') as "updatedByName",to_char(m.added_at,'YYYY-MM-DD') as added ${from} order by ${order} ${at ? "limit $10 offset $11" : ""}`,
					at ? [...args, at.limit, at.offset] : args,
				)
			).rows.map(({ ownerActive, ownerAssignedAt, ...row }) => ({
				...row,
				ownerProtected: isOwnerProtected(
					{
						ownerId: row.ownerId,
						ownerActive,
						ownerAssignedAt,
						lastTouchedAt: row.touched,
						nextFollowUpAt: row.follow,
					},
					today,
				),
			})),
	};
}
type ListFunnel = {
	total: number;
	internal: number;
	external: number;
	dueFollow: number;
	inProgress: number;
	advanced: number;
	stageCounts: Record<MemberStage, number>;
	byIntent: Record<string, number>;
};

export function listBoard(
	user: string,
	list: string,
	filter: MemberFilter,
	page: number,
	boardView = false,
) {
	return withReadSnapshot({ account: user }, async (c) => {
		const [header] = await readLists(c, user, {
			id: list,
			today: filter.today,
		});
		if (!header) return null;
		const [funnelResult, intentResult, ownerResult] = await Promise.all([
			c.query<{
				total: number;
				internal: number;
				external: number;
				dueFollow: number;
			}>(
				`select
 count(*)::int as total,
 count(*) filter (where p.talent_type = '在职员工')::int as internal,
 count(*) filter (where p.talent_type = '外部候选人')::int as external,
 count(*) filter (where p.touch_intent <> '' and p.next_follow_up_at is not null and p.next_follow_up_at <= coalesce($2::date, current_date))::int as "dueFollow"
 from sourcing_list_member m
 join sourcing_list l on l.id = m.list_id join person_card p using (person_id)
 where l.id = $1`,
				[list, filter.today ?? null],
			),
			c.query<{ intent: string; n: number }>(
				`select p.touch_intent as intent, count(*)::int as n
 from sourcing_list_member m
 join sourcing_list l on l.id = m.list_id join person_card p using (person_id)
 where l.id = $1 and p.touch_intent <> ''
 group by p.touch_intent`,
				[list],
			),
			c.query<{ id: string; name: string; count: number }>(
				`select p.owner_id as id, p.owner_name as name, count(*)::int as count
 from sourcing_list_member m
 join sourcing_list l on l.id = m.list_id join person_card p using (person_id)
 where l.id = $1 and p.talent_type = '外部候选人' and p.owner_id is not null
 group by p.owner_id, p.owner_name
 order by p.owner_name, p.owner_id`,
				[list],
			),
		]);
		const fRow = funnelResult.rows[0] ?? {
			total: 0,
			internal: 0,
			external: 0,
			dueFollow: 0,
		};
		const byIntent: Record<string, number> = {};
		for (const row of intentResult.rows) byIntent[row.intent] = row.n;
		const funnel: ListFunnel = {
			...fRow,
			inProgress: header.inProgress,
			advanced: header.advanced,
			stageCounts: header.stageCounts,
			byIntent,
		};

		const query = readMembers(c, user, list, filter);
		const n = await query.count();
		const at = boardView
			? {
					page: 1,
					limit: BOARD_LIMIT,
					offset: 0,
					pages: Math.max(1, Math.ceil(n / BOARD_LIMIT)),
				}
			: pageAt(n, page);
		return {
			boardLimit: BOARD_LIMIT,
			boardTruncated: boardView && n > BOARD_LIMIT,
			list: header,
			funnel,
			owners: ownerResult.rows,
			table: tablePage(await query.rows(at), n, at),
		};
	});
}
export async function listExportRows(
	user: string,
	list: string,
	filter: MemberFilter,
) {
	const rows = await withReadSnapshot({ account: user }, (c) =>
		readMembers(c, user, list, filter).rows({
			limit: EXPORT_MAX + 1,
			offset: 0,
		}),
	);
	if (rows.length > EXPORT_MAX) throw new Error(EXPORT_LIMIT_HINT);
	if (rows.length) await recordExport(user, rows);
	return rows;
}

async function isolatedMatch(
	store: DbExecutor,
	spec: SearchSpec,
	root: string,
	person: string,
) {
	await store.execute(sql`savepoint list_match`);
	try {
		return await matchPerson(store, queryOfSpec(spec), root, person);
	} catch {
		await store.execute(sql`rollback to savepoint list_match`);
		console.warn("寻访清单匹配跳过无法执行的搜索条件");
		return null;
	} finally {
		await store.execute(sql`release savepoint list_match`);
	}
}
export type PersonListData = Awaited<ReturnType<typeof personLists>>;

export async function personLists(user: string, person: string) {
	const { members, eligible } = await withReadSnapshot(
		{ account: user },
		async (c) => ({
			members: (
				await c.query<{
					id: string;
					name: string;
					stage: MemberStage;
					visibility: ListVisibility;
					isOwner: boolean;
					canRemove: boolean;
				}>(
					`select l.id,l.name,m.stage,l.visibility,(l.owner_id=$2) as "isOwner",
 (l.status='active' and (l.owner_id=$2 or viewer.role='admin')) is true as "canRemove"
 from sourcing_list l
 join sourcing_list_member m on m.list_id=l.id
 join auth_user viewer on viewer.id=$2 and viewer.banned is not true
 where m.person_id=$1 order by l.name,l.id`,
					[person, user],
				)
			).rows,
			eligible: (
				await c.query<{ eligible: boolean }>(
					"select exists(select 1 from sourcing_list where owner_id=$1 and status='active' and search_root_id is not null) as eligible",
					[user],
				)
			).rows[0]?.eligible,
		}),
	);
	const matches = eligible
		? await withCorpusSnapshot({ account: user }, async (store) => {
				const rows = await store.execute<Linked & { inList: boolean }>(
					sql`select ${sql.raw(columns)},exists(select from sourcing_list_member m where m.list_id=l.id and m.person_id=${person}) as "inList" ${sql.raw(linked)} where l.owner_id=${user} and l.status='active' and tail.spec is not null order by l.name,l.id`,
				);
				const found = [];
				const byRoot = new Map<
					string,
					Awaited<ReturnType<typeof matchPerson>>
				>();
				for (const row of rows.rows) {
					if (!row.root || !row.turn || !row.spec) continue;
					let match = byRoot.get(row.root);
					if (match === undefined) {
						match = await isolatedMatch(store, row.spec, row.root, person);
						byRoot.set(row.root, match);
					}
					if (match)
						found.push({
							...match,
							listId: row.id,
							listName: row.name,
							turnId: row.turn,
							inList: row.inList,
						});
				}
				return found;
			}).catch(() => {
				console.warn("寻访清单匹配快照不可用");
				return [];
			})
		: [];
	return { members, matches };
}
