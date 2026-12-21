import "@tanstack/react-start/server-only";
import { prunePhrases } from "#/capabilities/corpus/phrases";
import {
	activateRange,
	removeOrphanPerson,
} from "#/capabilities/ingestion/profile";
import type { CandidateFilters } from "#/kernel/candidates";
import type { FollowFields } from "#/kernel/follow-ups";
import { listQueryText, pageAt, tablePage } from "#/kernel/paging";
import type { PersonRole } from "#/kernel/person-status";
import { escapeLike } from "#/kernel/sql";
import { type ProfileVisibility, profileRangeOf } from "#/kernel/visibility";
import { recordPeople } from "#/platform/audit/audit";
import { CAN_OPERATE_POOL, CAN_READ_POOL } from "#/platform/db/access";
import { corpusTransaction } from "#/platform/db/corpus-session";
import { PERSON_ROLE, roleMatches } from "#/platform/db/person-role";
import {
	asReader,
	lockPoolOperator,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { TOUCH_ORDER } from "#/platform/db/touch-order";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import {
	dueFor,
	FALLBACK_TOUCH_AUTHOR,
	FOLLOW_FIELDS,
	followDateFilter,
} from "./follow-ups";

/**
 * 删除一份外部资料（PDF 原件或招聘批次资料）。批次资料连同同一可见范围内随批次导入的面试记录一起删除；
 * 同一可见范围内剩余的最新一版重新成为检索经历、教育与联系方式的来源，没有任何资料的人员整体清理。
 * 回退写回了尚未解析的经历段时 needsDerive 为真。
 */
export async function removeSource(user: string, sourceId: string) {
	assertModuleEnabled("pool");
	return corpusTransaction(async (c) => {
		const { admin } = await lockPoolOperator(c, user);
		const {
			rows: [source],
		} = await asReader(c, user, () =>
			c.query<{
				person_id: string;
				source_kind: "pdf_resume" | "recruiting_batch";
				visibility: ProfileVisibility;
				org_path: string | null;
				created_by: string | null;
			}>(
				"select person_id,source_kind,visibility,org_path,created_by from profile_source where id=$1 and visibility is not null",
				[sourceId],
			),
		);
		if (!source) throw new Error("找不到这份资料");
		if (source.created_by !== user && !admin)
			throw new Error("只有上传这份资料的人或管理员可以删除");
		const range = profileRangeOf(source.visibility, source.org_path);
		const args = [source.person_id, range.visibility, range.orgPath];
		await c.query("delete from profile_source where id=$1", [sourceId]);
		if (source.source_kind === "recruiting_batch") {
			await c.query(
				"delete from person_identity where person_id=$1 and kind='candidate_id' and visibility=$2 and org_path is not distinct from $3",
				args,
			);
			await c.query(
				"delete from interview_process where person_id=$1 and visibility=$2 and org_path is not distinct from $3",
				args,
			);
		}
		const { needsDerive } = await activateRange(c, source.person_id, range);
		const removedPerson = await removeOrphanPerson(c, source.person_id);
		await prunePhrases(c);
		await recordPeople(c, {
			action: "talent-remove",
			userId: user,
			personIds: [source.person_id],
		});
		return { removedPerson, needsDerive };
	});
}

export async function candidateTodos(user: string, today?: string) {
	assertModuleEnabled("pool");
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

export async function candidateBoard(
	user: string,
	query: CandidateFilters & {
		today?: string;
		tab: "members" | "imports";
		page: number;
		q?: string;
	},
) {
	assertModuleEnabled("pool");
	const q = listQueryText(query.q);
	const pattern = q ? `%${escapeLike(q)}%` : null;
	return withReadSnapshot({ account: user }, async (c) => {
		const access = await c.query(
			`select 1 from auth_user u where u.id = $1 and u.banned is not true and ${CAN_READ_POOL} and (($2 = 'members' and not $3::boolean) or ${CAN_OPERATE_POOL})`,
			[user, query.tab, Boolean(query.owner === "mine" || query.pendingOnly)],
		);
		if (!access.rowCount) throw new Error("无权查看外部人才库");
		const {
			rows: [imports],
		} = await c.query<{ pending: number }>(
			"select count(*)::int as pending from resume_import where status in ('review','failed')",
		);
		const pendingImports = imports?.pending ?? 0;
		const external =
			"exists(select from profile_source s where s.person_id=p.person_id and s.visibility is not null)";
		const { rows: owners } = await c.query<{ id: string; name: string }>(
			`select distinct p.owner_id as id,p.owner_name as name from person_card p
 where ${external} and p.owner_id is not null order by name,id`,
		);
		const board = { pendingImports, owners, q };
		if (query.tab === "members") {
			const ownerFilter = query.owner ?? null;
			const membersFrom = `from person_card p
 cross join (select coalesce($5::date,current_date) as today) calendar
 left join lateral (
   select t.notes from person_touch t where t.person_id=p.person_id and t.notes<>''
   order by ${TOUCH_ORDER} limit 1
 ) last on p.talent_type='外部候选人'
 where ${external}
 and ($6::text is null
   or ($6 = 'mine' and p.owner_id = $2)
   or ($6 = 'unassigned' and p.talent_type = '外部候选人' and p.owner_id is null)
   or ($6 not in ('mine', 'unassigned') and p.owner_id = $6))
 and ($3::text is null or p.touch_intent=$3)
 and ${followDateFilter("$4", "calendar.today")}
 and ($1::text is null or p.name ilike $1 or ${roleMatches("$1")}
 or p.owner_name ilike $1 or last.notes ilike $1)`;
			const args = [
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
			const { rows } = await c.query<
				PersonRole &
					FollowFields & { personId: string; name: string; latestNotes: string }
			>(
				`select p.person_id as "personId",p.name,${PERSON_ROLE},${FOLLOW_FIELDS},coalesce(last.notes,'') as "latestNotes"
 ${membersFrom} order by ${sort} p.name,p.person_id limit $7 offset $8`,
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
		const importsFrom = `from resume_import where ($1::text is null or filename ilike $1 or message ilike $1)
 ${query.pendingOnly ? "and status in ('review','failed')" : ""}`;
		const {
			rows: [importSummary],
		} = await c.query<{ total: number; active: boolean }>(
			`select (select count(*)::int ${importsFrom}) as total,
				exists(select from resume_import where status in ('queued','processing')) as active`,
			[pattern],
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
				visibility: ProfileVisibility;
				org_path: string | null;
			}>(
				`select id,filename,status,message,person_id,visibility,org_path ${importsFrom} order by created_at desc,id limit $2 offset $3`,
				[pattern, at.limit, at.offset],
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
