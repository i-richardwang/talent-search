import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { corpusTransaction } from "#/corpus/session";
import { CAN_OPERATE_POOL } from "#/db/pool-access";
import { asReader, lockPoolOperator, withReadSnapshot } from "#/db/snapshot";
import { localDate } from "#/lib/format";
import { ORG_SEPARATOR } from "#/lib/org";
import {
	isOwnerProtected,
	type OwnerMutation,
	ownerMutation,
} from "#/lib/talent-pool";
import type { PersonOwnerSummary } from "#/search/result";
import { CONTACTABLE_PEOPLE } from "./person-touches";

type OwnerCandidate = { id: string; name: string };
type OwnerState = {
	personId: string;
	ownerId: string | null;
	ownerName: string;
	ownerActive: boolean;
	ownerAssignedAt: Date | null;
	lastTouchedAt: string | null;
	nextFollowUpAt: string | null;
};

// $2 是组织路径分隔符，$3 是操作人，u 是待分配的账号。
const SHARED_SCOPE = `exists(select from account_scope a join account_scope b on
 (starts_with(a.org_path || $2,b.org_path || $2) or starts_with(b.org_path || $2,a.org_path || $2))
 where a.user_id=$3 and b.user_id=u.id)`;

async function contactable(c: PoolClient, user: string, people: string[]) {
	const { rows } = await asReader(c, user, () =>
		c.query<{ person_id: string }>(
			`select distinct person_id from (${CONTACTABLE_PEOPLE}) p where person_id=any($1)`,
			[people],
		),
	);
	return new Set(rows.map((p) => p.person_id));
}

export function changePersonOwner(
	user: string,
	input: OwnerMutation,
	today = localDate(new Date()),
) {
	const data = ownerMutation.parse(input);
	return corpusTransaction(async (c) => {
		const actor = await lockPoolOperator(c, user);
		const admin = actor.role === "admin";
		const people =
			data.action === "assign" ? [...new Set(data.people)] : [data.personId];
		const targetId =
			data.action === "claim"
				? user
				: data.action === "release"
					? null
					: data.toUserId;
		let target: OwnerCandidate | null = null;
		if (targetId === user) target = actor;
		else if (targetId !== null) {
			const { rows } = await c.query<OwnerCandidate>(
				`select u.id,u.name from auth_user u where u.id=$1 and u.banned is not true and ${CAN_OPERATE_POOL}
     and ($4::boolean or ${SHARED_SCOPE}) for share of u`,
				[targetId, ORG_SEPARATOR, user, admin],
			);
			target = rows[0] ?? null;
			if (!target) throw new Error("目标账号不可用或无权查看并维护该候选人");
		}
		const { rows } = await asReader(c, user, () =>
			c.query<OwnerState>(
				`select person_id as "personId",owner_id as "ownerId",owner_name as "ownerName",owner_active as "ownerActive",
    owner_assigned_at as "ownerAssignedAt",last_touched_at::text as "lastTouchedAt",next_follow_up_at::text as "nextFollowUpAt"
    from person_card where person_id=any($1) and person_id in (${CONTACTABLE_PEOPLE})`,
				[people],
			),
		);
		if (data.action !== "assign" && !rows.length)
			throw new Error("找不到可分配跟进人的候选人");
		const visibleToTarget =
			target && target.id !== user
				? await contactable(c, target.id, people)
				: null;
		const protectedIds = new Set<string>();
		if (
			!admin &&
			(data.action === "assign" ||
				(data.action === "claim" && !data.confirmTakeover))
		) {
			const active = rows.filter((p) => isOwnerProtected(p, today));
			for (const [owner, owned] of Map.groupBy(active, (p) => p.ownerId)) {
				if (!owner || owner === user) continue;
				for (const id of await contactable(
					c,
					owner,
					owned.map((p) => p.personId),
				))
					protectedIds.add(id);
			}
		}
		const changes: string[] = [];
		for (const p of rows) {
			if (
				(data.action === "transfer" || data.action === "release") &&
				!admin &&
				p.ownerId !== user
			)
				throw new Error("仅当前跟进人或管理员可以转交或释放跟进归属");
			if (visibleToTarget && !visibleToTarget.has(p.personId)) {
				if (data.action === "assign") continue;
				throw new Error("目标账号无权查看该候选人");
			}
			if (p.ownerId === targetId) continue;
			if (protectedIds.has(p.personId)) {
				if (data.action === "assign") continue;
				throw new Error(
					`${p.ownerName} 正处于近期跟进保护期，请确认沟通后再接管`,
				);
			}
			changes.push(p.personId);
		}
		if (changes.length && target)
			await c.query(
				`insert into person_owner(person_id,owner_id,assigned_by)
    select unnest($1::text[]),$2,$3 on conflict(person_id) do update set
    owner_id=excluded.owner_id,assigned_by=excluded.assigned_by,assigned_at=excluded.assigned_at`,
				[changes, target.id, user],
			);
		else if (changes.length)
			await c.query("delete from person_owner where person_id=any($1)", [
				changes,
			]);
		return data.action === "assign"
			? { updated: changes.length, skipped: people.length - changes.length }
			: { ownerId: targetId, ownerName: target?.name ?? "" };
	});
}

/** 查询能以可联系外部候选人视角看到此人、且具备外部池维护权限的在用账号。 */
export function ownerCandidatesFor(
	user: string,
	personId: string,
): Promise<OwnerCandidate[]> {
	return withReadSnapshot("all", async (c) => {
		const { rows } = await c.query<OwnerCandidate>(
			`select u.id, u.name
			 from auth_user u
			 where u.banned is not true
			   and ${CAN_OPERATE_POOL}
               and (exists(select from auth_user where id=$3 and role='admin') or ${SHARED_SCOPE})
			   and exists (
			     select 1 from pool_member m
			     join talent_pool p on p.id = m.pool_id
			     where m.person_id = $1
			       and (
			         p.visibility = 'public'
			         or (
			           p.visibility = 'org'
			           and exists (
			             select 1 from account_scope s
			             where s.user_id = u.id
			               and starts_with(p.org_path || $2, s.org_path || $2)
			           )
			         )
			       )
			   )
			   and not exists (
			     select 1 from employment e
			     join account_scope s on s.user_id = u.id
			     where e.person_id = $1
			       and starts_with(e.cur_dept_path || $2, s.org_path || $2)
			   )
			 order by u.name, u.id`,
			[personId, ORG_SEPARATOR, user],
		);
		if (!rows.some((row) => row.id === user)) return [];
		return rows;
	});
}

/** 查询当前操作人在指定人才池（或全部外池）内可批量分配跟进的同组织在用维护同事。 */
export function poolAssigneesFor(
	user: string,
	poolId?: string | null,
): Promise<OwnerCandidate[]> {
	return withReadSnapshot("all", async (c) => {
		const { rows } = await c.query<OwnerCandidate>(
			`select u.id, u.name
			 from auth_user u
			 where u.banned is not true
			   and ${CAN_OPERATE_POOL}
			   and (exists(select from auth_user where id=$3 and role='admin') or ${SHARED_SCOPE})
			   and (
			     $1::text is null
			     or exists (
			       select 1 from talent_pool p
			       where p.id = $1
			         and (
			           p.visibility = 'public'
			           or (
			             p.visibility = 'org'
			             and exists (
			               select 1 from account_scope s
			               where s.user_id = u.id
			                 and starts_with(p.org_path || $2, s.org_path || $2)
			             )
			           )
			         )
			     )
			   )
			 order by u.name, u.id`,
			[poolId ?? null, ORG_SEPARATOR, user],
		);
		if (!rows.some((row) => row.id === user)) return [];
		return rows;
	});
}

export async function ownerFor(
	c: PoolClient,
	p: OwnerState & { talentType: string },
	today = localDate(new Date()),
): Promise<PersonOwnerSummary> {
	const external = p.talentType === "外部候选人";
	const {
		rows: [viewer],
	} = await c.query<{
		id: string;
		admin: boolean;
		operate: boolean;
	}>(`select u.id,u.role='admin' as admin,
  (${CAN_OPERATE_POOL}) as operate from auth_user u where u.id=current_setting('talent.scope',true) and u.banned is not true`);
	const canOperate = external && Boolean(viewer?.operate);
	const isOwner = viewer?.id === p.ownerId;
	const activeProtection =
		p.ownerId !== null &&
		isOwnerProtected(p, today) &&
		(isOwner ||
			(await contactable(c, p.ownerId, [p.personId])).has(p.personId));
	return {
		id: p.ownerId,
		name: p.ownerName,
		assignedAt: p.ownerAssignedAt?.toISOString() ?? null,
		activeProtection,
		canClaim: canOperate && !isOwner,
		canTransfer: canOperate && (isOwner || Boolean(viewer?.admin)),
		canRelease:
			canOperate && p.ownerId !== null && (isOwner || Boolean(viewer?.admin)),
	};
}
