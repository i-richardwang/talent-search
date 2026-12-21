import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import {
	FOLLOW_FIELDS,
	followDateFilter,
} from "#/capabilities/pool/follow-ups";
import { matchPerson } from "#/capabilities/search/execute";
import { DomainError } from "#/kernel/errors";
import type { FollowFields } from "#/kernel/follow-ups";
import { orgPathOf } from "#/kernel/org";
import { pageAt, tablePage } from "#/kernel/paging";
import type { PersonRole } from "#/kernel/person-status";
import { activeConditions, queryOfSpec } from "#/kernel/search/compile";
import { labelsInSentence } from "#/kernel/search/query";
import type { SearchSpec } from "#/kernel/search/spec";
import {
	DEFAULT_STAGE,
	type HomeList,
	type ListStatus,
	type ListVisibility,
	type MemberEntry,
	type MemberFilter,
	type MemberStage,
	memberChangeRefusal,
	type PersonListData,
	validateListRange,
} from "#/kernel/sourcing-list";
import { escapeLike } from "#/kernel/sql";
import {
	type SourcingCommand,
	type SourcingCommandKind,
	sourcingCommand,
} from "#/kernel/workspace-ops";
import {
	canCollaborateListSql,
	isAdminSql,
	orgContains,
} from "#/platform/db/access";
import { PERSON_ROLE, roleMatches } from "#/platform/db/person-role";
import {
	asReader,
	type DbExecutor,
	withCorpusSnapshot,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { withTransaction } from "#/platform/db/transaction";
import {
	assertModuleEnabled,
	moduleEnabled,
} from "#/platform/runtime/deployment";

const BOARD_LIMIT = 200;
const HOME_LIST_COUNT = 4;

type ListRange = { visibility: ListVisibility; orgPath: string | null };

async function resolveVisibility(
	c: PoolClient,
	user: string,
	inputVisibility: ListVisibility | undefined,
	inputOrgPath: string | null | undefined,
	current?: ListRange,
): Promise<ListRange> {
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
	if (!checked.ok) throw new DomainError(checked.error);
	return { visibility: checked.visibility, orgPath: checked.orgPath };
}

/** 阶段或备注不是默认值时才记录修改人，与逐项修改阶段、备注的口径一致。 */
const editedBy = (stage: string, note: string) =>
	`case when coalesce(${stage},$5)<>$5 or coalesce(${note},'')<>'' then $6 end`;

type MemberCounts = {
	added: number;
	existing: number;
	skipped: number;
	addedIds: string[];
};

async function addVisible(
	c: PoolClient,
	user: string,
	list: string,
	entries: readonly MemberEntry[],
): Promise<MemberCounts> {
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

type MemberState = { stage: MemberStage; note: string };

/** 不在清单则按给定阶段、备注加入；已在清单则只改给出的项，给出的与现状一样就什么都不写。 */
async function upsertMember(
	c: PoolClient,
	user: string,
	list: string,
	member: MemberEntry,
): Promise<{ before: MemberState | null; after: MemberState }> {
	const visible = await asReader(c, user, () =>
		c.query("select 1 from person_card where person_id=$1", [member.personId]),
	);
	if (!visible.rowCount) throw new DomainError("找不到这位人员");
	const {
		rows: [before],
	} = await c.query<MemberState>(
		"select stage,note from sourcing_list_member where list_id=$1 and person_id=$2 for update",
		[list, member.personId],
	);
	if (!before) {
		const after = {
			stage: member.stage ?? DEFAULT_STAGE,
			note: member.note ?? "",
		};
		await c.query(
			`insert into sourcing_list_member(list_id,person_id,stage,note,updated_by)
			 values($1,$2,coalesce($3,$5),coalesce($4,''),${editedBy("$3", "$4")})`,
			[
				list,
				member.personId,
				member.stage ?? null,
				member.note ?? null,
				DEFAULT_STAGE,
				user,
			],
		);
		return { before: null, after };
	}
	const after = {
		stage: member.stage ?? before.stage,
		note: member.note ?? before.note,
	};
	if (after.stage !== before.stage || after.note !== before.note)
		await c.query(
			"update sourcing_list_member set stage=$3,note=$4,updated_by=$5 where list_id=$1 and person_id=$2",
			[list, member.personId, after.stage, after.note, user],
		);
	return { before, after };
}

/** 只有创建人能改清单本身；成员的增改移按共享协作口径判定。 */
const OWNER_ONLY: Partial<Record<SourcingCommandKind, string>> = {
	list_update: "仅清单创建人可以修改清单信息",
	list_set_status: "仅清单创建人可以归档或恢复",
	delete_list: "仅清单创建人可以删除清单",
};

type ListMeta = ListRange & {
	name: string;
	brief: string;
	status: ListStatus;
	root: string | null;
	summary: string;
};

export type ListDetail =
	| { kind: "create_list"; range: ListRange }
	| { kind: "list_update"; before: ListMeta; after: ListMeta }
	| { kind: "list_set_status"; before: ListStatus }
	| {
			kind: "list_upsert_member";
			before: MemberState | null;
			after: MemberState;
	  }
	| { kind: "delete_list" | "list_add_people" | "list_remove_member" };

export type ListChange = MemberCounts & {
	list: string;
	name: string;
	/** 库里是否真的写了东西；没有变化的修改不动更新时间与修改人。 */
	changed: boolean;
	detail: ListDetail;
};

/** 关联搜索最新一轮里启用的条件，写成一句给看不到这次搜索的协作者。 */
async function searchSummaryOf(c: PoolClient, user: string, root: string) {
	const {
		rows: [latest],
	} = await c.query<{ spec: SearchSpec }>(
		`select spec from search_turn where root_turn_id=$1 and owner_id=$2 and spec is not null
		 order by created_at desc,id desc limit 1`,
		[root, user],
	);
	return (
		(latest && labelsInSentence(activeConditions(latest.spec))) || "搜索条件"
	);
}

/**
 * 清单的全部写操作，须在调用方的事务里执行：预检、批量执行与界面逐条提交走的都是这一个函数。
 * 业务拒绝抛 DomainError；没有实际变化时 changed 为假，且不写库。
 */
export async function changeListIn(
	c: PoolClient,
	user: string,
	input: SourcingCommand,
): Promise<ListChange> {
	assertModuleEnabled("sourcing");
	const command = sourcingCommand.parse(input);
	const {
		rows: [actor],
	} = await c.query<{ admin: boolean; collaborate: boolean }>(
		`select (${isAdminSql("u")}) is true as admin, (${canCollaborateListSql("u", moduleEnabled("pool"))}) is true as collaborate
		 from auth_user u where id=$1 and banned is not true for share`,
		[user],
	);
	if (!actor) throw new DomainError("账号不可用");

	const none: MemberCounts = {
		added: 0,
		existing: 0,
		skipped: 0,
		addedIds: [],
	};
	if (command.kind === "create_list") {
		const list = randomUUID();
		const root = command.root ?? null;
		if (root) await assertOwnRoot(c, user, root);
		const range = await resolveVisibility(
			c,
			user,
			command.visibility,
			command.orgPath,
		);
		await c.query(
			`insert into sourcing_list(id,owner_id,name,brief,visibility,org_path,search_root_id,search_summary)
			 values($1,$2,$3,$4,$5,$6,$7,$8)`,
			[
				list,
				user,
				command.name,
				command.brief,
				range.visibility,
				range.orgPath,
				root,
				root ? await searchSummaryOf(c, user, root) : "",
			],
		);
		const counts = command.members?.length
			? await addVisible(c, user, list, command.members)
			: none;
		return {
			list,
			name: command.name,
			changed: true,
			detail: { kind: "create_list", range },
			...counts,
		};
	}

	const list = command.listId;
	const {
		rows: [locked],
	} = await c.query<ListMeta & { ownerId: string }>(
		`select name,brief,status,search_root_id as root,search_summary as summary,visibility,
			org_path as "orgPath",owner_id as "ownerId"
		 from sourcing_list where id=$1 for update`,
		[list],
	);
	const visible =
		locked &&
		(
			await asReader(c, user, () =>
				c.query("select 1 from sourcing_list where id=$1", [list]),
			)
		).rowCount;
	if (!locked || !visible) throw new DomainError("找不到这份清单");
	const { ownerId, ...meta } = locked;
	const isOwner = ownerId === user;
	const done = (
		changed: boolean,
		detail: ListDetail,
		counts: MemberCounts = none,
		name = meta.name,
	): ListChange => ({ list, name, changed, detail, ...counts });
	const touch = () =>
		c.query("update sourcing_list set updated_at=now() where id=$1", [list]);

	const ownerOnly = OWNER_ONLY[command.kind];
	if (ownerOnly) {
		if (!isOwner) throw new DomainError(ownerOnly);
	} else {
		const refusal = memberChangeRefusal(
			{ status: meta.status, isOwner },
			actor,
			command.kind === "list_remove_member" ? "remove" : "edit",
		);
		if (refusal) throw new DomainError(refusal);
	}

	switch (command.kind) {
		case "list_update": {
			const root = command.root !== undefined ? command.root : meta.root;
			if (root && root !== meta.root) await assertOwnRoot(c, user, root);
			const range = await resolveVisibility(
				c,
				user,
				command.visibility,
				command.orgPath,
				meta,
			);
			const after: ListMeta = {
				...meta,
				...range,
				name: command.name ?? meta.name,
				brief: command.brief ?? meta.brief,
				root,
				summary: root ? await searchSummaryOf(c, user, root) : "",
			};
			const changed =
				after.name !== meta.name ||
				after.brief !== meta.brief ||
				after.root !== meta.root ||
				after.visibility !== meta.visibility ||
				after.orgPath !== meta.orgPath;
			// 条件摘要随创建人的搜索变化，顺手补齐，不算一次修改。
			if (changed || after.summary !== meta.summary)
				await c.query(
					`update sourcing_list set name=$2,brief=$3,search_root_id=$4,visibility=$5,org_path=$6,search_summary=$7,
						updated_at=case when $8 then now() else updated_at end where id=$1`,
					[
						list,
						after.name,
						after.brief,
						after.root,
						after.visibility,
						after.orgPath,
						after.summary,
						changed,
					],
				);
			return done(
				changed,
				{ kind: "list_update", before: meta, after },
				none,
				after.name,
			);
		}
		case "list_set_status": {
			const changed = command.status !== meta.status;
			if (changed)
				await c.query(
					"update sourcing_list set status=$2,updated_at=now() where id=$1",
					[list, command.status],
				);
			return done(changed, { kind: "list_set_status", before: meta.status });
		}
		case "delete_list":
			await c.query("delete from sourcing_list where id=$1", [list]);
			return done(true, { kind: "delete_list" });
		case "list_add_people": {
			const counts = await addVisible(
				c,
				user,
				list,
				command.people.map((personId) => ({ personId })),
			);
			if (counts.added) await touch();
			return done(counts.added > 0, { kind: "list_add_people" }, counts);
		}
		case "list_upsert_member": {
			const { before, after } = await upsertMember(c, user, list, {
				personId: command.personId,
				stage: command.stage,
				note: command.note,
			});
			const changed =
				!before || before.stage !== after.stage || before.note !== after.note;
			if (changed) await touch();
			return done(
				changed,
				{ kind: "list_upsert_member", before, after },
				before
					? { ...none, existing: 1 }
					: { ...none, added: 1, addedIds: [command.personId] },
			);
		}
		case "list_remove_member": {
			const member = await asReader(c, user, () =>
				c.query(
					"select 1 from sourcing_list_member where list_id=$1 and person_id=$2",
					[list, command.personId],
				),
			);
			if (!member.rowCount) throw new DomainError("这位人员不在清单中");
			await c.query(
				"delete from sourcing_list_member where list_id=$1 and person_id=$2",
				[list, command.personId],
			);
			await touch();
			return done(true, { kind: "list_remove_member" });
		}
	}
}

async function assertOwnRoot(c: PoolClient, user: string, root: string) {
	const found = await c.query(
		"select id from search_turn where id=$1 and root_turn_id=id and owner_id=$2 for key share",
		[root, user],
	);
	if (!found.rowCount) throw new DomainError("找不到这次搜索");
}

/** 独立事务里改一次清单；不经执行器、不记审计，只供脚本与测试直接准备数据。 */
export async function changeList(user: string, input: SourcingCommand) {
	const { list, added, existing, skipped, addedIds } = await withTransaction(
		(c) => changeListIn(c, user, input),
	);
	return { list, added, existing, skipped, addedIds };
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
	summary: string;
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
 (l.status='active' and (l.owner_id=$1 or ${canCollaborateListSql("viewer", moduleEnabled("pool"))})) is true as "canEditMembers",
 (l.status='active' and (l.owner_id=$1 or ${isAdminSql("viewer")})) is true as "canRemoveMembers",
 case when l.owner_id = $1 then l.search_root_id else null end as root,
 case when l.owner_id = $1 then tail.raw_text else null end as title,
 case when l.owner_id = $1 then tail.id else null end as turn,
 tail.spec, l.search_summary as summary
 from sourcing_list l
 join auth_user viewer on viewer.id=$1 and viewer.banned is not true
 left join (${searchTails}) tail on tail.root_turn_id = l.search_root_id and tail.owner_id = l.owner_id
 where ($2::text is null or l.id = $2) and ($3::text is null or l.status = $3)
 order by ${limit !== undefined ? "(l.owner_id = $1) desc," : ""} l.updated_at desc, l.created_at desc, l.id limit $4`,
		[user, id ?? null, status ?? null, limit ?? null],
	);
	return result.rows.map(({ spec, title, summary, ...row }) => ({
		...row,
		// 需求原话与搜索链入口只给创建人；协作者读不到创建人的搜索记录，只见清单自带的条件摘要。
		title: row.isOwner
			? title ||
				labelsInSentence(activeConditions(spec)) ||
				(row.turn ? "搜索条件" : "")
			: summary,
	}));
}
export async function listLists(user: string) {
	assertModuleEnabled("sourcing");
	return withReadSnapshot({ account: user }, (c) => readLists(c, user));
}

export async function homeLists(user: string): Promise<HomeList[]> {
	assertModuleEnabled("sourcing");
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
	assertModuleEnabled("sourcing");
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
					`select p.person_id as "personId",p.name,${PERSON_ROLE},${FOLLOW_FIELDS},m.stage,m.note,coalesce(editor.name,'') as "updatedByName" ${from} order by ${order} limit $10 offset $11`,
					[...args, at.limit, at.offset],
				)
			).rows,
	};
}
export async function listBoard(
	user: string,
	list: string,
	filter: MemberFilter,
	page: number,
	boardView = false,
) {
	assertModuleEnabled("sourcing");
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
async function isolatedMatch(
	store: DbExecutor,
	spec: SearchSpec,
	person: string,
) {
	await store.execute(sql`savepoint list_match`);
	try {
		return await matchPerson(store, queryOfSpec(spec), person);
	} catch {
		await store.execute(sql`rollback to savepoint list_match`);
		console.warn("寻访清单匹配跳过无法执行的搜索条件");
		return null;
	} finally {
		await store.execute(sql`release savepoint list_match`);
	}
}
/** 此人所在的清单；须在已声明账号范围的读取快照里调用。 */
export async function personListMemberships(
	c: PoolClient,
	user: string,
	person: string,
): Promise<PersonListData["members"]> {
	const { rows } = await c.query<PersonListData["members"][number]>(
		`select l.id,l.name,m.stage,m.note,coalesce(editor.name,'') as "updatedByName",l.visibility,
 (l.status='active' and (l.owner_id=$2 or ${isAdminSql("viewer")})) is true as "canRemove"
 from sourcing_list l
 join sourcing_list_member m on m.list_id=l.id
 join auth_user viewer on viewer.id=$2 and viewer.banned is not true
 left join auth_user editor on editor.id=m.updated_by
 where m.person_id=$1 order by l.name,l.id`,
		[person, user],
	);
	return rows;
}

/** 此人在自己各份清单的关联搜索里匹配得怎样：每个关联搜索都要按条件重算一遍，只有档案页用。 */
export async function personListMatches(
	user: string,
	person: string,
): Promise<PersonListData["matches"]> {
	const eligible = await withReadSnapshot(
		{ account: user },
		async (c) =>
			(
				await c.query<{ eligible: boolean }>(
					"select exists(select 1 from sourcing_list where owner_id=$1 and status='active' and search_root_id is not null) as eligible",
					[user],
				)
			).rows[0]?.eligible,
	);
	if (!eligible) return [];
	return withCorpusSnapshot({ account: user }, async (store) => {
		const rows = await store.execute<Linked & { inList: boolean }>(
			sql`select ${sql.raw(columns)},exists(select from sourcing_list_member m where m.list_id=l.id and m.person_id=${person}) as "inList" ${sql.raw(linked)} where l.owner_id=${user} and l.status='active' and tail.spec is not null order by l.name,l.id`,
		);
		const found: PersonListData["matches"] = [];
		const byRoot = new Map<string, Awaited<ReturnType<typeof matchPerson>>>();
		for (const row of rows.rows) {
			if (!row.root || !row.turn || !row.spec) continue;
			let match = byRoot.get(row.root);
			if (match === undefined) {
				match = await isolatedMatch(store, row.spec, person);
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
	});
}
