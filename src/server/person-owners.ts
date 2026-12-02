import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { corpusTransaction } from "#/corpus/session";
import { CAN_OPERATE_POOL } from "#/db/pool-access";
import {
	asReader,
	type DbExecutor,
	lockPoolOperator,
	withReadSnapshot,
} from "#/db/snapshot";
import { ORG_SEPARATOR } from "#/lib/org";
import { type OwnerMutation, ownerMutation } from "#/lib/talent-pool";
import type { PersonOwnerSummary } from "#/search/result";
import { CONTACTABLE_PEOPLE } from "./person-touches";

type OwnerCandidate = {
	id: string;
	name: string;
};

/** 认领、转交或释放外部候选人的跟进归属。写者锁内按操作人和目标账号各自读者视角核验可见性。 */
export function changePersonOwner(user: string, input: OwnerMutation) {
	const data = ownerMutation.parse(input);
	return corpusTransaction(async (c) => {
		await lockPoolOperator(c, user);
		const {
			rows: [actor],
		} = await c.query<{ role: string | null; name: string }>(
			"select role, name from auth_user where id=$1",
			[user],
		);
		const isAdmin = actor?.role === "admin";
		const visible = await asReader(c, user, () =>
			c.query(`select 1 from (${CONTACTABLE_PEOPLE}) p where person_id=$1`, [
				data.personId,
			]),
		);
		if (!visible.rowCount) throw new Error("找不到可分配跟进人的候选人");

		const {
			rows: [current],
		} = await c.query<{ owner_id: string; name: string }>(
			"select po.owner_id, u.name from person_owner po join auth_user u on u.id=po.owner_id where po.person_id=$1 for update of po",
			[data.personId],
		);

		switch (data.action) {
			case "claim": {
				if (!current) {
					await c.query(
						"insert into person_owner(person_id, owner_id, assigned_by) values($1, $2, $2)",
						[data.personId, user],
					);
					return { ownerId: user, ownerName: actor?.name ?? "" };
				}
				if (current.owner_id === user)
					return { ownerId: user, ownerName: current.name };
				if (!isAdmin)
					throw new Error(`该候选人已由 ${current.name} 跟进，请联系其转交`);
				await c.query(
					"update person_owner set owner_id=$2, assigned_by=$2, assigned_at=now() where person_id=$1",
					[data.personId, user],
				);
				return { ownerId: user, ownerName: actor?.name ?? "" };
			}
			case "transfer": {
				if (!isAdmin && current?.owner_id !== user)
					throw new Error("仅当前跟进人或管理员可以转交跟进归属");
				const {
					rows: [target],
				} = await c.query<{ id: string; name: string }>(
					`select u.id, u.name from auth_user u where u.id=$1 and u.banned is not true and ${CAN_OPERATE_POOL} for share`,
					[data.toUserId],
				);
				if (!target) throw new Error("目标账号不可用或没有人才池维护权限");
				const targetVisible = await asReader(c, target.id, () =>
					c.query(
						`select 1 from (${CONTACTABLE_PEOPLE}) p where person_id=$1`,
						[data.personId],
					),
				);
				if (!targetVisible.rowCount)
					throw new Error("目标账号无权查看该候选人");
				await c.query(
					`insert into person_owner(person_id, owner_id, assigned_by, assigned_at)
					 values($1, $2, $3, now())
					 on conflict(person_id) do update
					 set owner_id = excluded.owner_id, assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at`,
					[data.personId, target.id, user],
				);
				return { ownerId: target.id, ownerName: target.name };
			}
			case "release": {
				if (!isAdmin && current?.owner_id !== user)
					throw new Error("仅当前跟进人或管理员可以释放跟进归属");
				if (current)
					await c.query("delete from person_owner where person_id=$1", [
						data.personId,
					]);
				return { ownerId: null, ownerName: "" };
			}
		}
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
			[personId, ORG_SEPARATOR],
		);
		if (!rows.some((row) => row.id === user)) return [];
		return rows;
	});
}

/** 在档案读取快照中计算当前账号对候选人跟进归属的可操作权限。 */
export async function ownerFor(
	store: DbExecutor,
	person: {
		talentType: string;
		ownerId: string | null;
		ownerName: string;
	},
): Promise<PersonOwnerSummary> {
	if (person.talentType !== "外部候选人")
		return {
			id: null,
			name: "",
			canClaim: false,
			canTransfer: false,
			canRelease: false,
		};
	const {
		rows: [viewer],
	} = await store.execute<{
		id: string;
		isAdmin: boolean;
		canOperate: boolean;
	}>(sql`
		select u.id,
			(u.role = 'admin') as "isAdmin",
			(${sql.raw(CAN_OPERATE_POOL)}) as "canOperate"
		from auth_user u
		where u.id = current_setting('talent.scope', true)
		  and u.banned is not true`);
	const canOperate = Boolean(viewer?.canOperate);
	const isAdmin = Boolean(viewer?.isAdmin);
	const isOwner = Boolean(viewer && person.ownerId === viewer.id);
	return {
		id: person.ownerId,
		name: person.ownerName,
		canClaim: canOperate && (person.ownerId === null || (!isOwner && isAdmin)),
		canTransfer: canOperate && (isOwner || isAdmin),
		canRelease: canOperate && person.ownerId !== null && (isOwner || isAdmin),
	};
}
