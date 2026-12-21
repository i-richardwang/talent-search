import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import {
	type OwnerMutation,
	ownerActions,
	ownerMutation,
	protectedOwnerWarning,
	takeoverNeedsConfirm,
} from "#/kernel/candidates";
import { DomainError } from "#/kernel/errors";
import type { PersonRole } from "#/kernel/person-status";
import type { PersonOwnerSummary } from "#/kernel/search/result";
import {
	CAN_OPERATE_POOL,
	externalTo,
	isAdminSql,
	orgContains,
} from "#/platform/db/access";
import { PERSON_ROLE } from "#/platform/db/person-role";
import {
	asReader,
	lockPoolOperator,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { withTransaction } from "#/platform/db/transaction";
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

type Move =
	| { kind: "change" | "same" | "confirm" }
	| { kind: "refused"; reason: string };

/**
 * 跟进人能否从现状变成 to，认领、转交、释放与批量分配共用这一条规则：
 * 转交与释放只有当前跟进人或管理员能做；接手人要看得到这位候选人；
 * 从别人保护期内接手须先确认（管理员不受限）。
 */
function ownerMove(
	p: OwnerState,
	to: string | null,
	action: OwnerMutation["action"],
	actor: { id: string; admin: boolean },
	visibleToTarget: ReadonlySet<string> | null,
): Move {
	if (
		(action === "transfer" || action === "release") &&
		!actor.admin &&
		p.ownerId !== actor.id
	)
		return {
			kind: "refused",
			reason:
				action === "transfer"
					? "仅当前跟进人或管理员可以转交跟进"
					: "仅当前跟进人或管理员可以释放跟进",
		};
	if (visibleToTarget && !visibleToTarget.has(p.personId))
		return { kind: "refused", reason: "目标账号无权查看该候选人" };
	if (p.ownerId === to) return { kind: "same" };
	return takeoverNeedsConfirm(p, actor)
		? { kind: "confirm" }
		: { kind: "change" };
}

export type OwnerChange = {
	updated: number;
	skipped: number;
	changedIds: string[];
	/** 接手人的显示名；释放时为空。 */
	toName: string | null;
	/** 单人操作时这位候选人改动前的情况。 */
	subject: (PersonRole & OwnerState & { name: string }) | null;
	/** 批量分配里没有改的各有多少人。 */
	missing: number;
	unseen: number;
	held: number;
	/** 要从这位跟进人的保护期内接手，还没有得到确认。 */
	confirm: string | null;
};

/**
 * 跟进人的全部调整，须在调用方的事务里执行。onProtected 决定保护期内未确认的接手怎么办：
 * apply 照样改（预检时试做，或用户已对着预检确认），refuse 不改；两种情况都在 confirm 里报出原跟进人。
 */
export async function changePersonOwnerIn(
	c: PoolClient,
	user: string,
	input: OwnerMutation,
	onProtected: "apply" | "refuse" = "refuse",
): Promise<OwnerChange> {
	assertModuleEnabled("pool");
	const data = ownerMutation.parse(input);
	const { admin } = await lockPoolOperator(c, user);
	const actor = { id: user, admin };
	const people =
		data.action === "assign" ? [...new Set(data.people)] : [data.personId];
	const targetId =
		data.action === "claim"
			? user
			: data.action === "release"
				? null
				: data.toUserId;
	let toName: string | null = null;
	if (targetId !== null) {
		const {
			rows: [target],
		} = await c.query<{ name: string }>(
			`select u.name from auth_user u where u.id=$1 and ${ASSIGNABLE} for share of u`,
			[targetId, user],
		);
		if (!target) throw new DomainError("对方账号不能接手外部候选人的跟进");
		toName = target.name;
	}
	const { rows } = await asReader(c, user, () =>
		c.query<NonNullable<OwnerChange["subject"]>>(
			`select p.person_id as "personId",p.name,${PERSON_ROLE},p.owner_id as "ownerId",p.owner_name as "ownerName",
				p.owner_protected as "ownerProtected"
			 from person_card p where p.person_id=any($1) and p.person_id in (${CONTACTABLE_PEOPLE})`,
			[people],
		),
	);
	const single = data.action !== "assign";
	if (single && !rows.length)
		throw new DomainError("找不到可分配跟进人的候选人");
	const visibleToTarget =
		targetId !== null && targetId !== user
			? await asReader(c, targetId, () => queryContactable(c, people))
			: null;
	const explicit = data.action === "claim" && data.confirmTakeover === true;
	const changes: string[] = [];
	let unseen = 0;
	let held = 0;
	let confirm: string | null = null;
	for (const p of rows) {
		const move = ownerMove(p, targetId, data.action, actor, visibleToTarget);
		if (move.kind === "refused") {
			if (single) throw new DomainError(move.reason);
			unseen++;
		} else if (move.kind === "confirm" && !explicit) {
			if (!single) held++;
			else {
				confirm = p.ownerName;
				if (onProtected === "apply") changes.push(p.personId);
			}
		} else if (move.kind !== "same") changes.push(p.personId);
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
		toName,
		subject: single ? (rows[0] ?? null) : null,
		missing: people.length - rows.length,
		unseen,
		held,
		confirm,
	};
}

/** 独立事务里调整一次跟进人；不经执行器、不记审计，只供脚本与测试直接准备数据。 */
export async function changePersonOwner(user: string, input: OwnerMutation) {
	return withTransaction(async (c) => {
		const change = await changePersonOwnerIn(c, user, input);
		if (change.confirm !== null)
			throw new DomainError(protectedOwnerWarning(change.confirm));
		const { updated, skipped, changedIds } = change;
		return { updated, skipped, changedIds };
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
