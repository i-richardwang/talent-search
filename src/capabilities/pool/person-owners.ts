import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import type { PersonOwnerSummary } from "#/capabilities/search/result";
import {
	type OwnerMutation,
	ownerActions,
	ownerMutation,
	protectedOwnerRefusal,
	takeoverNeedsConfirm,
} from "#/kernel/candidates";
import {
	CAN_OPERATE_POOL,
	externalTo,
	isAdminSql,
	orgContains,
} from "#/platform/db/access";
import { corpusTransaction } from "#/platform/db/corpus-session";
import {
	asReader,
	lockPoolOperator,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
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
 and (u.id=$2 or exists(select from auth_user actor where actor.id=$2 and ${isAdminSql("actor")}) or exists(select from account_scope a join account_scope b on
 (${orgContains("a.org_path", "b.org_path")} or ${orgContains("b.org_path", "a.org_path")})
 where a.user_id=$2 and b.user_id=u.id))`;

/** 须在目标账号的读取范围内调用。 */
export async function queryContactable(
	c: PoolClient,
	people: readonly string[],
) {
	const { rows } = await c.query<{ person_id: string }>(
		`select distinct person_id from (${CONTACTABLE_PEOPLE}) p where person_id=any($1)`,
		[people],
	);
	return new Set(rows.map((p) => p.person_id));
}

export async function changePersonOwner(user: string, input: OwnerMutation) {
	assertModuleEnabled("pool");
	const data = ownerMutation.parse(input);
	return corpusTransaction(async (c) => {
		const { admin } = await lockPoolOperator(c, user);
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
				? await asReader(c, targetId, () => queryContactable(c, people))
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
				takeoverNeedsConfirm(p, { id: user, admin }) &&
				(data.action === "assign" ||
					(data.action === "claim" && !data.confirmTakeover))
			) {
				if (data.action === "assign") continue;
				throw new Error(protectedOwnerRefusal(p.ownerName));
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
		return {
			updated: changes.length,
			skipped: people.length - changes.length,
			changedIds: changes,
		};
	});
}

/** 须在全部范围内调用：要看到操作人范围之外的同事账号。 */
export async function queryAssignees(
	c: PoolClient,
	user: string,
	person: string | null,
) {
	const { rows } = await c.query<OwnerCandidate>(
		`select u.id,u.name from auth_user u
		 where ${ASSIGNABLE}
		 and ($1::text is null or ${externalTo("u.id", "$1")}) order by u.name,u.id`,
		[person, user],
	);
	return rows.some((row) => row.id === user) ? rows : [];
}

function assignees(user: string, person: string | null) {
	return withReadSnapshot("all", (c) => queryAssignees(c, user, person));
}

export async function ownerCandidatesFor(user: string, personId: string) {
	assertModuleEnabled("pool");
	return assignees(user, personId);
}

/** 批量分配时逐人复核目标账号能否查看，此处只列出可维护外部人才库的同事。 */
export async function assigneesFor(user: string) {
	assertModuleEnabled("pool");
	return assignees(user, null);
}

export async function ownerFor(
	c: PoolClient,
	p: OwnerState & { talentType: string },
): Promise<PersonOwnerSummary> {
	const {
		rows: [viewer],
	} = await c.query<{
		id: string;
		admin: boolean;
		operate: boolean;
	}>(`select u.id,(${isAdminSql("u")}) is true as admin,
  (${CAN_OPERATE_POOL}) is true as operate from auth_user u where u.id=current_setting('talent.scope',true) and u.banned is not true`);
	return {
		id: p.ownerId,
		name: p.ownerName,
		activeProtection: p.ownerProtected,
		...ownerActions(
			{
				external: p.talentType === "外部候选人",
				ownerId: p.ownerId,
				ownerProtected: p.ownerProtected,
			},
			viewer ?? { id: null, admin: false, operate: false },
		),
	};
}
