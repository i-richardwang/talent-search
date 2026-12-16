import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { pool } from "#/db";
import { canCollaborateListSql, isAdminSql, orgContains } from "#/db/access";
import { PERSON_ROLE, roleMatches } from "#/db/person-role";
import {
	asReader,
	type DbExecutor,
	withCorpusSnapshot,
	withReadSnapshot,
} from "#/db/snapshot";
import { EXPORT_LIMIT_HINT, EXPORT_MAX } from "#/lib/export";
import { orgPathOf } from "#/lib/org";
import { pageAt, tablePage } from "#/lib/paging";
import type { PersonRole } from "#/lib/person-status";
import {
	DEFAULT_STAGE,
	type ListMutation,
	type ListStatus,
	type ListVisibility,
	listMutation,
	type MemberEntry,
	type MemberFilter,
	type MemberStage,
	validateListRange,
} from "#/lib/sourcing-list";
import { escapeLike } from "#/lib/sql";
import { matchPerson } from "#/search/execute";
import { labelsInSentence } from "#/search/query";
import { activeConditions, queryOfSpec, type SearchSpec } from "#/search/spec";
import { recordExport } from "./export";
import {
	FOLLOW_FIELDS,
	type FollowFields,
	followDateFilter,
} from "./follow-ups";

const BOARD_LIMIT = 200;
const HOME_LIST_COUNT = 4;

async function resolveVisibility(
	c: PoolClient,
	user: string,
	inputVisibility: ListVisibility | undefined,
	inputOrgPath: string | null | undefined,
	current?: { visibility: ListVisibility; orgPath: string | null },
): Promise<{ visibility: ListVisibility; orgPath: string | null }> {
	const org =
		inputVisibility === "org" && inputOrgPath ? orgPathOf(inputOrgPath) : "";
	const allowed = org
		? Boolean(
				(
					await c.query(
						`select 1 from account_scope s where s.user_id=$2 and ${orgContains("s.org_path", "$1")} limit 1`,
						[org, user],
					)
				).rowCount,
			)
		: false;
	const checked = validateListRange(
		inputVisibility,
		inputOrgPath,
		() => allowed,
		current,
	);
	if (!checked.ok) throw new Error(checked.error);
	return { visibility: checked.visibility, orgPath: checked.orgPath };
}

/** 阶段或备注不是默认值时才记录修改人，与逐项修改阶段、备注的口径一致。 */
const editedBy = (stage: string, note: string) =>
	`case when coalesce(${stage},$5)<>$5 or coalesce(${note},'')<>'' then $6 end`;

async function addVisible(
	c: PoolClient,
	user: string,
	list: string,
	entries: readonly MemberEntry[],
) {
	const byPerson = new Map(entries.map((entry) => [entry.personId, entry]));
	const ids = [...byPerson.keys()];
	const visible = await asReader(c, user, () =>
		c.query<{ person_id: string }>(
			"select person_id from person_card where person_id=any($1)",
			[ids],
		),
	);
	const rows = visible.rows.flatMap((p) => byPerson.get(p.person_id) ?? []);
	const inserted = await c.query<{ person_id: string }>(
		`insert into sourcing_list_member(list_id,person_id,stage,note,updated_by)
		 select $1,m.person_id,coalesce(m.stage,$5),coalesce(m.note,''),${editedBy("m.stage", "m.note")}
		 from unnest($2::text[],$3::text[],$4::text[]) m(person_id,stage,note)
		 on conflict do nothing
		 returning person_id`,
		[
			list,
			rows.map((m) => m.personId),
			rows.map((m) => m.stage ?? null),
			rows.map((m) => m.note ?? null),
			DEFAULT_STAGE,
			user,
		],
	);
	const addedIds = inserted.rows.map((r) => r.person_id);
	const added = addedIds.length;
	return {
		added,
		existing: visible.rows.length - added,
		skipped: ids.length - visible.rows.length,
		addedIds,
	};
}

/** 不在清单则按给定阶段、备注加入；已在清单则只改给出的项。 */
async function upsertMember(
	c: PoolClient,
	user: string,
	list: string,
	member: MemberEntry,
) {
	const visible = await asReader(c, user, () =>
		c.query("select 1 from person_card where person_id=$1", [member.personId]),
	);
	if (!visible.rowCount) throw new Error("找不到这位人员");
	const {
		rows: [row],
	} = await c.query<{ inserted: boolean }>(
		`insert into sourcing_list_member as m(list_id,person_id,stage,note,updated_by)
		 values($1,$2,coalesce($3,$5),coalesce($4,''),${editedBy("$3", "$4")})
		 on conflict(list_id,person_id) do update set stage=coalesce($3,m.stage),note=coalesce($4,m.note),
		 updated_by=case when $3::text is not null or $4::text is not null then $6 else m.updated_by end
		 returning (xmax = 0) as inserted`,
		[
			list,
			member.personId,
			member.stage ?? null,
			member.note ?? null,
			DEFAULT_STAGE,
			user,
		],
	);
	return row?.inserted
		? { added: 1, existing: 0, skipped: 0, addedIds: [member.personId] }
		: { added: 0, existing: 1, skipped: 0, addedIds: [] as string[] };
}

export async function changeList(user: string, input: ListMutation) {
	const data = listMutation.parse(input);
	const c = await pool.connect();
	let discard = true;
	try {
		await c.query("begin");
		const {
			rows: [actor],
		} = await c.query<{ admin: boolean; collaborate: boolean }>(
			`select (${isAdminSql("u")}) is true as admin, (${canCollaborateListSql("u")}) is true as collaborate
			 from auth_user u where id=$1 and banned is not true for share`,
			[user],
		);
		if (!actor) throw new Error("账号不可用");

		const list = data.action === "create" ? randomUUID() : data.list;
		let lockedMeta:
			| {
					name: string;
					brief: string;
					root: string | null;
					visibility: ListVisibility;
					orgPath: string | null;
			  }
			| undefined;

		if (
			data.action === "edit" ||
			data.action === "link" ||
			data.action === "status" ||
			data.action === "delete"
		) {
			const locked = await c.query<NonNullable<typeof lockedMeta>>(
				`select name, brief, search_root_id as root, visibility, org_path as "orgPath"
				 from sourcing_list where id=$1 and owner_id=$2 for update`,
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
			if (locked.rows[0]?.owner_id !== user) {
				if (data.action === "remove" && !actor.admin)
					throw new Error("仅清单创建人或管理员可移出成员");
				if (!actor.collaborate) throw new Error("只读账号无法修改共享清单成员");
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

		let counts = {
			added: 0,
			existing: 0,
			skipped: 0,
			addedIds: [] as string[],
		};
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
				const entries = [
					...data.people.map((personId) => ({ personId })),
					...(data.members ?? []),
				];
				if (entries.length) counts = await addVisible(c, user, list, entries);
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
						data.name ?? lockedMeta?.name,
						data.brief ?? lockedMeta?.brief,
						data.root !== undefined ? data.root : (lockedMeta?.root ?? null),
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
				counts = await addVisible(
					c,
					user,
					list,
					data.people.map((personId) => ({ personId })),
				);
				break;
			case "upsert-member":
				counts = await upsertMember(c, user, list, {
					personId: data.person,
					stage: data.stage,
					note: data.note,
				});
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
						"update sourcing_list_member set stage=$3, updated_by=$4 where list_id=$1 and person_id=$2",
						[list, data.person, data.stage, user],
					);
				else if (data.action === "note")
					await c.query(
						"update sourcing_list_member set note=$3, updated_by=$4 where list_id=$1 and person_id=$2",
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
	isOwner: boolean;
};

async function readLists(
	c: PoolClient,
	user: string,
	{
		id,
		status,
		limit,
	}: { id?: string; status?: ListStatus; limit?: number } = {},
) {
	const result = await c.query<RawListRow>(
		`select l.id, l.name, l.brief, l.status, l.visibility, l.org_path as "orgPath",
 (l.owner_id = $1) as "isOwner",
 (l.status='active' and (l.owner_id=$1 or ${canCollaborateListSql("viewer")})) is true as "canEditMembers",
 (l.status='active' and (l.owner_id=$1 or ${isAdminSql("viewer")})) is true as "canRemoveMembers",
 case when l.owner_id = $1 then l.search_root_id else null end as root,
 case when l.owner_id = $1 then tail.raw_text else null end as title,
 case when l.owner_id = $1 then tail.id else null end as turn,
 tail.spec
 from sourcing_list l
 join auth_user viewer on viewer.id=$1 and viewer.banned is not true
 left join (${searchTails}) tail on tail.root_turn_id = l.search_root_id and tail.owner_id = l.owner_id
 where ($2::text is null or l.id = $2) and ($3::text is null or l.status = $3)
 order by ${limit !== undefined ? "(l.owner_id = $1) desc," : ""} l.updated_at desc, l.created_at desc, l.id limit $4`,
		[user, id ?? null, status ?? null, limit ?? null],
	);
	return result.rows.map(({ spec, title, ...row }) => ({
		...row,
		// 仅创建人可见需求原话与搜索链入口，协作者仅见启用条件标签
		title:
			(row.isOwner && title) ||
			labelsInSentence(activeConditions(spec)) ||
			(row.turn ? "搜索条件" : ""),
	}));
}
export function listLists(user: string) {
	return withReadSnapshot({ account: user }, (c) => readLists(c, user));
}

export function homeLists(user: string) {
	return withReadSnapshot({ account: user }, async (c) =>
		(
			await readLists(c, user, { limit: HOME_LIST_COUNT, status: "active" })
		).map(({ id, name, visibility }) => ({
			id,
			name,
			visibility,
		})),
	);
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

type Member = PersonRole &
	FollowFields & {
		personId: string;
		empId: string | null;
		accessKey: string;
		name: string;
		stage: MemberStage;
		note: string;
		updatedByName: string;
	};
function readMembers(
	c: PoolClient,
	user: string,
	list: string,
	filter: MemberFilter,
) {
	const from = `from sourcing_list_member m
 join person_card p using (person_id)
 left join auth_user editor on editor.id=m.updated_by
 cross join (select coalesce($6::date, current_date) as today) calendar
 where m.list_id = $1 and ($2::text is null or p.talent_type = $2)
 and ($4::text is null or p.touch_intent = $4)
 and ($7::text is null or m.stage = $7)
 and ($9::text is null
  or ($9 = 'mine' and p.owner_id = $8)
  or ($9 = 'unassigned' and p.talent_type = '外部候选人' and p.owner_id is null)
  or ($9 not in ('mine', 'unassigned') and p.owner_id = $9))
 and ${followDateFilter("$5", "calendar.today")}
 and (p.name ilike $3 or ${roleMatches("$3")} or p.owner_name ilike $3 or m.note ilike $3)`;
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
		rows: async (at: { limit: number; offset: number }): Promise<Member[]> =>
			(
				await c.query<Member>(
					`select p.person_id as "personId",p.emp_id as "empId",p.access_key as "accessKey",p.name,${PERSON_ROLE},${FOLLOW_FIELDS},m.stage,m.note,coalesce(editor.name,'') as "updatedByName" ${from} order by ${order} limit $10 offset $11`,
					[...args, at.limit, at.offset],
				)
			).rows,
	};
}
export function listBoard(
	user: string,
	list: string,
	filter: MemberFilter,
	page: number,
	boardView = false,
) {
	return withReadSnapshot({ account: user }, async (c) => {
		const [header] = await readLists(c, user, { id: list });
		if (!header) return null;
		const {
			rows: [{ members } = { members: 0 }],
		} = await c.query<{ members: number }>(
			`select count(*)::int as members
			 from sourcing_list_member m join person_card p using(person_id)
			 where m.list_id=$1`,
			[list],
		);
		const { rows: groups } = await c.query<{
			id: string | null;
			name: string;
			count: number;
		}>(
			`select p.owner_id as id, p.owner_name as name, count(*)::int as count
			 from sourcing_list_member m join person_card p using(person_id)
			 where m.list_id=$1 and p.talent_type='外部候选人'
			 group by p.owner_id,p.owner_name order by p.owner_name,p.owner_id`,
			[list],
		);
		const externalMembers = groups.reduce((sum, g) => sum + g.count, 0);
		const owners = groups.flatMap(({ id, name }) =>
			id === null ? [] : [{ id, name }],
		);
		const query = readMembers(c, user, list, filter);
		const n = await query.count();
		const at = boardView ? pageAt(n, 1, BOARD_LIMIT) : pageAt(n, page);
		return {
			boardLimit: BOARD_LIMIT,
			boardTruncated: boardView && n > BOARD_LIMIT,
			list: { ...header, members },
			externalMembers,
			owners,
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
					note: string;
					updatedByName: string;
					visibility: ListVisibility;
					canRemove: boolean;
				}>(
					`select l.id,l.name,m.stage,m.note,coalesce(editor.name,'') as "updatedByName",l.visibility,
 (l.status='active' and (l.owner_id=$2 or ${isAdminSql("viewer")})) is true as "canRemove"
 from sourcing_list l
 join sourcing_list_member m on m.list_id=l.id
 join auth_user viewer on viewer.id=$2 and viewer.banned is not true
 left join auth_user editor on editor.id=m.updated_by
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
