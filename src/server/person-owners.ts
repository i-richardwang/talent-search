import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { corpusTransaction } from "#/corpus/session";
import {
	CAN_OPERATE_POOL,
	externalTo,
	orgContains,
	poolVisibleTo,
} from "#/db/pool-access";
import { asReader, lockPoolOperator, withReadSnapshot } from "#/db/snapshot";
import { type OwnerMutation, ownerMutation } from "#/lib/talent-pool";
import type { PersonOwnerSummary } from "#/search/result";
import { CONTACTABLE_PEOPLE } from "./person-touches";

type OwnerCandidate = { id: string; name: string };
type OwnerState = {
	personId: string;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
};

// $2 是操作人，u 是待分配的账号。
const ASSIGNABLE = `u.banned is not true and ${CAN_OPERATE_POOL}
 and (u.id=$2 or exists(select from auth_user actor where actor.id=$2 and actor.role='admin') or exists(select from account_scope a join account_scope b on
 (${orgContains("a.org_path", "b.org_path")} or ${orgContains("b.org_path", "a.org_path")})
 where a.user_id=$2 and b.user_id=u.id))`;

async function contactable(c: PoolClient, user: string, people: string[]) {
	const { rows } = await asReader(c, user, () =>
		c.query<{ person_id: string }>(
			`select distinct person_id from (${CONTACTABLE_PEOPLE}) p where person_id=any($1)`,
			[people],
		),
	);
	return new Set(rows.map((p) => p.person_id));
}

export function changePersonOwner(user: string, input: OwnerMutation) {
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
		if (targetId !== null && targetId !== user) {
			const { rowCount } = await c.query(
				`select 1 from auth_user u where u.id=$1 and ${ASSIGNABLE} for share of u`,
				[targetId, user],
			);
			if (!rowCount) throw new Error("目标账号不可用或无权查看并维护该候选人");
		}
		const { rows } = await asReader(c, user, () =>
			c.query<OwnerState>(
				`select person_id as "personId",owner_id as "ownerId",owner_name as "ownerName",owner_protected as "ownerProtected"
    from person_card where person_id=any($1) and person_id in (${CONTACTABLE_PEOPLE})`,
				[people],
			),
		);
		if (data.action !== "assign" && !rows.length)
			throw new Error("找不到可分配跟进人的候选人");
		const visibleToTarget =
			targetId !== null && targetId !== user
				? await contactable(c, targetId, people)
				: null;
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
			if (
				!admin &&
				p.ownerId !== user &&
				p.ownerProtected &&
				(data.action === "assign" ||
					(data.action === "claim" && !data.confirmTakeover))
			) {
				if (data.action === "assign") continue;
				throw new Error(
					`${p.ownerName} 正处于近期跟进保护期，请确认沟通后再接管`,
				);
			}
			changes.push(p.personId);
		}
		if (changes.length && targetId !== null)
			await c.query(
				`insert into person_owner(person_id,owner_id)
    select unnest($1::text[]),$2 on conflict(person_id) do update set
    owner_id=excluded.owner_id,assigned_at=excluded.assigned_at`,
				[changes, targetId],
			);
		else if (changes.length)
			await c.query("delete from person_owner where person_id=any($1)", [
				changes,
			]);
		return { updated: changes.length, skipped: people.length - changes.length };
	});
}

function assignees(user: string, target: string | null, eligible: string) {
	return withReadSnapshot("all", async (c) => {
		const { rows } = await c.query<OwnerCandidate>(
			`select u.id,u.name from auth_user u
			 where ${ASSIGNABLE}
			 and (${eligible}) order by u.name,u.id`,
			[target, user],
		);
		return rows.some((row) => row.id === user) ? rows : [];
	});
}

export function ownerCandidatesFor(user: string, personId: string) {
	return assignees(user, personId, externalTo("u.id", "$1"));
}

export function poolAssigneesFor(user: string, poolId: string | null) {
	return assignees(
		user,
		poolId,
		`exists(select from talent_pool p where ($1::text is null or p.id=$1) and ${poolVisibleTo("u.id")} and ${poolVisibleTo("$2")})`,
	);
}

export async function ownerFor(
	c: PoolClient,
	p: OwnerState & { talentType: string },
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
	return {
		id: p.ownerId,
		name: p.ownerName,
		activeProtection: p.ownerProtected,
		claim:
			!canOperate || isOwner
				? null
				: p.ownerProtected && !viewer?.admin
					? "confirm"
					: "direct",
		canTransfer: canOperate && (isOwner || Boolean(viewer?.admin)),
		canRelease:
			canOperate && p.ownerId !== null && (isOwner || Boolean(viewer?.admin)),
	};
}
