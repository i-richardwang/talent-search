import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { pool } from "#/db";
import { canCollaborateListSql, isAdminSql, orgContains } from "#/db/access";
import { PERSON_ROLE } from "#/db/person-role";
import { withReadSnapshot } from "#/db/snapshot";
import type { Touch } from "#/ingestion/touch";
import { moduleEnabled } from "#/lib/deployment.server";
import {
	type CommitReceipt,
	type CommitResult,
	type OperationPreviewItem,
	WORKSPACE_OP_LABEL,
	type WorkspaceOp,
	type WorkspaceOpKind,
	workspaceOps,
} from "#/lib/workspace-ops";
import { type Actor, deniedReason } from "../access";
import { recordPeople, recordWorkspaceOp } from "../audit";
import { assigneesFor, contactableBy } from "../person-owners";
import { CONTACTABLE_PEOPLE, editableTouch } from "../person-touches";
import { failureMessage } from "./errors";
import {
	createListHandler,
	listAddPeopleHandler,
	listRemoveMemberHandler,
	listSetStatusHandler,
	listUpdateHandler,
	listUpsertMemberHandler,
} from "./ops-list";
import { setOwnerHandler } from "./ops-owner";
import { recordTouchHandler, reviseTouchHandler } from "./ops-touch";
import {
	blocked,
	type Facts,
	type GuideMode,
	type ListFact,
	type MemberFact,
	memberKey,
	type OpHandler,
	type OpOf,
	type PersonFact,
	type Written,
} from "./ops-types";

/** 编译期强制覆盖全部 WorkspaceOpKind，新增操作时只需在此注册一个内聚处理器。 */
const HANDLERS: { [K in WorkspaceOpKind]: OpHandler<K> } = {
	record_touch: recordTouchHandler,
	revise_touch: reviseTouchHandler,
	create_list: createListHandler,
	list_update: listUpdateHandler,
	list_upsert_member: listUpsertMemberHandler,
	list_add_people: listAddPeopleHandler,
	list_remove_member: listRemoveMemberHandler,
	list_set_status: listSetStatusHandler,
	set_owner: setOwnerHandler,
};

function dispatch<R>(
	op: WorkspaceOp,
	run: <K extends WorkspaceOpKind>(handler: OpHandler<K>, op: OpOf<K>) => R,
): R {
	const handler = HANDLERS[op.kind] as OpHandler<WorkspaceOpKind>;
	return run(handler, op);
}

/** 按当前账号能力列出可用的操作说明，供外部 MCP 与站内整理助手共用。 */
export function operationGuideFor(actor: Actor, mode: GuideMode): string[] {
	return (Object.values(HANDLERS) as OpHandler<WorkspaceOpKind>[])
		.filter((h) => actor.abilities[h.ability])
		.map((h) => (typeof h.guide === "function" ? h.guide(mode) : h.guide));
}

async function gather(actor: Actor, ops: WorkspaceOp[]): Promise<Facts> {
	const personSet = new Set<string>();
	const listSet = new Set<string>();
	const touchIds = new Set<number>();
	const orgSet = new Set<string>();
	const targetPeople = new Map<string, Set<string>>();

	for (const op of ops) {
		const refs = dispatch(op, (h, item) => h.refs?.(item, actor));
		if (!refs) continue;
		for (const id of refs.people ?? []) personSet.add(id);
		for (const id of refs.lists ?? []) listSet.add(id);
		for (const id of refs.touches ?? []) touchIds.add(id);
		for (const org of refs.orgs ?? []) if (org) orgSet.add(org);
		if (refs.assignee) {
			const bucket = targetPeople.get(refs.assignee.userId) ?? new Set();
			for (const id of refs.assignee.people) bucket.add(id);
			targetPeople.set(refs.assignee.userId, bucket);
		}
	}

	const assignees = targetPeople.size
		? new Map(
				(await assigneesFor(actor.id)).map((a) => [a.id, a.name] as const),
			)
		: new Map<string, string>();
	const targetVisible = new Map<string, Set<string>>();
	for (const [target, ids] of targetPeople)
		if (assignees.has(target))
			targetVisible.set(target, await contactableBy(target, [...ids]));

	return withReadSnapshot({ account: actor.id }, async (c) => {
		const touches = new Map<
			number,
			{ personId: string; touch: Touch } | null
		>();
		for (const id of touchIds) {
			const found = await editableTouch(c, id);
			touches.set(id, found);
			if (found) personSet.add(found.personId);
		}
		const personIds = [...personSet];
		const listIds = [...listSet];
		return {
			people: await readPeople(c, personIds),
			lists: await readLists(c, actor.id, listIds),
			members: await readMembers(c, listIds, personIds),
			touches,
			orgs: await readOrgs(c, actor.id, [...orgSet]),
			assignees,
			targetVisible,
		};
	});
}

async function readPeople(c: PoolClient, ids: string[]) {
	if (!ids.length) return new Map<string, PersonFact>();
	const { rows } = await c.query<PersonFact>(
		`select p.person_id as "personId",p.name,${PERSON_ROLE},p.owner_id as "ownerId",p.owner_name as "ownerName",
		 p.owner_protected as "ownerProtected",p.touch_intent as "touchIntent",p.next_follow_up_at::text as "nextFollowUpAt",
		 p.person_id in (${CONTACTABLE_PEOPLE}) as contactable
		 from person_card p where p.person_id=any($1)`,
		[ids],
	);
	return new Map(rows.map((p) => [p.personId, p]));
}

async function readLists(c: PoolClient, actor: string, ids: string[]) {
	if (!ids.length) return new Map<string, ListFact>();
	const { rows } = await c.query<ListFact>(
		`select l.id,l.name,l.brief,l.status,l.visibility,l.org_path as "orgPath",(l.owner_id=$1) as "isOwner",
		 (l.status='active' and (l.owner_id=$1 or ${canCollaborateListSql("viewer", moduleEnabled("pool"))})) is true as "canEditMembers",
		 (l.status='active' and (l.owner_id=$1 or ${isAdminSql("viewer")})) is true as "canRemoveMembers"
		 from sourcing_list l join auth_user viewer on viewer.id=$1 and viewer.banned is not true
		 where l.id=any($2::text[])`,
		[actor, ids],
	);
	return new Map(rows.map((l) => [l.id, l]));
}

async function readMembers(c: PoolClient, lists: string[], people: string[]) {
	if (!lists.length || !people.length) return new Map<string, MemberFact>();
	const { rows } = await c.query<
		MemberFact & { listId: string; personId: string }
	>(
		`select list_id as "listId",person_id as "personId",stage,note from sourcing_list_member
		 where list_id=any($1::text[]) and person_id=any($2)`,
		[lists, people],
	);
	return new Map(
		rows.map((m) => [
			memberKey(m.listId, m.personId),
			{ stage: m.stage, note: m.note },
		]),
	);
}

async function readOrgs(c: PoolClient, actor: string, paths: string[]) {
	const orgs = new Map<string, boolean>();
	for (const org of paths) {
		const allowed = await c.query(
			`select 1 from account_scope s where s.user_id=$2 and ${orgContains("s.org_path", "$1")} limit 1`,
			[org, actor],
		);
		orgs.set(org, Boolean(allowed.rowCount));
	}
	return orgs;
}

/** 预检只读：在一个只读快照里解析全部引用并逐项给出状态，不写任何业务数据。 */
export async function previewOperations(
	actor: Actor,
	input: unknown,
): Promise<OperationPreviewItem[]> {
	const ops = workspaceOps.parse(input);
	const facts = await gather(actor, ops);
	const items = ops.map((op, index) => {
		const verdict = dispatch(op, (h, item) => {
			const target = h.target(facts, item);
			if (!actor.abilities[h.ability])
				return blocked(target, deniedReason(h.ability));
			return h.preview(actor, facts, item, target);
		});
		return {
			index,
			kind: op.kind,
			...(actor.canWrite
				? verdict
				: blocked(verdict.target, "当前令牌只能查看，不能修改数据")),
		};
	});
	if (actor.auth.kind === "token" && facts.people.size)
		await recordPeople(pool, {
			action: "view",
			userId: actor.id,
			personIds: [...facts.people.keys()],
		});
	return items;
}

function summaryOf(actor: Actor, written: Written[]) {
	const parts = [...Map.groupBy(written, (w) => w.kind)].map(
		([kind, items]) => {
			const custom = HANDLERS[kind].summarize;
			if (custom) return custom(items);
			const label = WORKSPACE_OP_LABEL[kind];
			const people = new Set(items.flatMap((w) => w.people)).size;
			return people ? `${label} ${people} 人` : `${label} ${items.length} 项`;
		},
	);
	const via =
		actor.auth.kind === "token" ? `经访问令牌 ${actor.auth.prefix}：` : "";
	return `${via}${parts.join("；")}`;
}

/**
 * 逐项委托领域服务执行，每项各自短事务、各自加锁，不把整批揉成一个长事务；
 * 一项失败不影响其他项，回执逐项说明。成功写入的项合记一条审计。
 */
export async function commitOperations(
	actor: Actor,
	input: unknown,
): Promise<CommitResult> {
	if (!actor.canWrite) throw new Error("当前令牌只能查看，不能修改数据");
	const ops = workspaceOps.parse(input);
	const receipts: CommitReceipt[] = [];
	const written: Written[] = [];
	for (const [index, op] of ops.entries()) {
		try {
			const { people, label, ...outcome } = await dispatch(op, (h, item) => {
				if (!actor.abilities[h.ability])
					throw new Error(deniedReason(h.ability));
				return h.apply(actor, item);
			});
			receipts.push({ index, kind: op.kind, ...outcome });
			if (outcome.status === "applied")
				written.push({ kind: op.kind, people, label });
		} catch (error) {
			receipts.push({
				index,
				kind: op.kind,
				status: "failed",
				message: failureMessage(error),
			});
		}
	}
	if (written.length) {
		try {
			await recordWorkspaceOp(
				pool,
				actor.id,
				summaryOf(actor, written),
				written.flatMap((w) => w.people),
			);
		} catch (error) {
			// 各业务项已独立提交，审计落盘异常只记日志、照常返回回执，避免调用方误判失败后重复提交非幂等联系。
			console.error("工作台操作审计写入失败", error);
		}
	}
	const count = (status: CommitReceipt["status"]) =>
		receipts.filter((r) => r.status === status).length;
	return {
		applied: count("applied"),
		skipped: count("skipped"),
		failed: count("failed"),
		receipts,
	};
}
