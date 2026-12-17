import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import {
	queryAssignees,
	queryContactable,
} from "#/capabilities/pool/person-owners";
import {
	CONTACTABLE_PEOPLE,
	editableTouch,
} from "#/capabilities/pool/person-touches";
import type {
	ListStatus,
	ListVisibility,
	MemberStage,
} from "#/kernel/sourcing-list";
import type { Touch } from "#/kernel/touch";
import type { Actor } from "#/platform/auth/access";
import { orgContains } from "#/platform/db/access";
import { PERSON_ROLE } from "#/platform/db/person-role";
import { asReader, inScope, withReadSnapshot } from "#/platform/db/snapshot";

export type PersonFact = {
	personId: string;
	name: string;
	talentType: string;
	curDept: string;
	curTitle: string;
	curLevel: string;
	recentCompany: string;
	recentTitle: string;
	ownerId: string | null;
	ownerName: string;
	ownerProtected: boolean;
	touchIntent: string | null;
	nextFollowUpAt: string | null;
	contactable: boolean;
};

export type ListFact = {
	id: string;
	name: string;
	brief: string;
	status: ListStatus;
	visibility: ListVisibility;
	orgPath: string | null;
	isOwner: boolean;
};

export type MemberFact = { stage: MemberStage; note: string };

/** 一批操作引用到的全部事实，预检只读这一份，不再逐项访问数据库。 */
export type Facts = {
	people: Map<string, PersonFact>;
	lists: Map<string, ListFact>;
	members: Map<string, MemberFact>;
	touches: Map<number, { personId: string; touch: Touch } | null>;
	orgs: Map<string, boolean>;
	assignees: Map<string, string>;
	targetVisible: Map<string, Set<string>>;
};

export type OpRefs = {
	people?: readonly string[];
	lists?: readonly string[];
	touches?: readonly number[];
	orgs?: readonly string[];
	assignee?: { userId: string; people: readonly string[] } | null;
};

export const memberKey = (list: string, person: string) =>
	`${list}\u0000${person}`;

/**
 * 在同一个可重复读只读快照里解析整批引用：操作人范围内的人、清单、成员与联系记录，
 * 全部范围内可接手的同事，以及各接手人范围内能看到的人，彼此口径一致。
 */
export function gather(actor: Actor, refs: readonly OpRefs[]): Promise<Facts> {
	const personSet = new Set<string>();
	const listSet = new Set<string>();
	const touchIds = new Set<number>();
	const orgSet = new Set<string>();
	const targetPeople = new Map<string, Set<string>>();
	for (const ref of refs) {
		for (const id of ref.people ?? []) personSet.add(id);
		for (const id of ref.lists ?? []) listSet.add(id);
		for (const id of ref.touches ?? []) touchIds.add(id);
		for (const org of ref.orgs ?? []) if (org) orgSet.add(org);
		if (ref.assignee) {
			const bucket = targetPeople.get(ref.assignee.userId) ?? new Set();
			for (const id of ref.assignee.people) bucket.add(id);
			targetPeople.set(ref.assignee.userId, bucket);
		}
	}

	return withReadSnapshot({ account: actor.id }, async (c) => {
		const assignees = targetPeople.size
			? new Map(
					(
						await inScope(c, "all", () => queryAssignees(c, actor.id, null))
					).map((a) => [a.id, a.name] as const),
				)
			: new Map<string, string>();
		const targetVisible = new Map<string, Set<string>>();
		for (const [target, ids] of targetPeople)
			if (assignees.has(target))
				targetVisible.set(
					target,
					await asReader(c, target, () => queryContactable(c, [...ids])),
				);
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
		`select l.id,l.name,l.brief,l.status,l.visibility,l.org_path as "orgPath",(l.owner_id=$1) as "isOwner"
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
