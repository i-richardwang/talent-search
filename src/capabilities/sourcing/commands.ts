import "@tanstack/react-start/server-only";
import { orgName, orgPathOf } from "#/kernel/org";
import {
	DEFAULT_STAGE,
	LIST_STATUS_LABEL,
	type ListVisibility,
	MEMBER_STAGES,
	memberChangeRefusal,
	validateListRange,
} from "#/kernel/sourcing-list";
import {
	AMBIGUOUS_DRAFT,
	COMMAND_LABEL,
	createListOp,
	deleteListOp,
	listAddPeopleOp,
	listRemoveMemberOp,
	listSetStatusOp,
	listUpdateOp,
	listUpsertMemberOp,
	uiCreateListOp,
	uiListUpdateOp,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { type Facts, type ListFact, memberKey } from "../facts";
import { defineCommand } from "../registry";
import { blocked, change, personLabel } from "../verdict";
import { changeList } from "./lists";

type ListChanged = Awaited<ReturnType<typeof changeList>>;

const unchanged = (list: string): ListChanged => ({
	list,
	added: 0,
	existing: 0,
	skipped: 0,
	addedIds: [],
});

function rangeLabel(visibility: ListVisibility, orgPath: string | null) {
	return visibility === "org" && orgPath
		? `${orgName(orgPath)} 内共享`
		: "仅自己可见";
}

function previewRange(
	facts: Facts,
	inputVisibility: ListVisibility | undefined,
	inputOrgPath: string | null | undefined,
	current?: { visibility: ListVisibility; orgPath: string | null },
): { range: string } | { error: string } {
	const checked = validateListRange(
		inputVisibility,
		inputOrgPath,
		(org) => Boolean(facts.orgs.get(org)),
		current,
	);
	if (!checked.ok) return { error: checked.error };
	return { range: rangeLabel(checked.visibility, checked.orgPath) };
}

const memberRefusal = (
	actor: Actor,
	list: ListFact | undefined,
	change: "edit" | "remove",
) =>
	memberChangeRefusal(
		list,
		{ admin: actor.admin, collaborate: actor.abilities["list:collaborate"] },
		change,
	);

const listTarget = (facts: Facts, listId: string) => {
	const list = facts.lists.get(listId);
	return list ? `「${list.name}」` : "清单";
};

const memberTarget = (facts: Facts, listId: string, personId: string) => {
	const p = facts.people.get(personId);
	return `${listTarget(facts, listId)} · ${p ? personLabel(p) : personId}`;
};

const rangeOrgs = (op: {
	visibility?: ListVisibility;
	orgPath?: string | null;
}) => (op.visibility === "org" && op.orgPath ? [orgPathOf(op.orgPath)] : []);

export const createList = defineCommand({
	kind: "create_list",
	label: COMMAND_LABEL.create_list,
	module: "sourcing",
	ability: "list:write",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: (channel) => (channel === "ui" ? uiCreateListOp : createListOp),
	guide:
		"create_list 新建清单（name、brief、visibility private|org、orgPath，可带 members[{personId,stage,note}]；默认仅自己可见）",
	refs: (op) => ({
		people: (op.members ?? []).map((m) => m.personId),
		orgs: rangeOrgs(op),
	}),
	target: (_facts, op) => `新清单「${op.name}」`,
	plan: (_actor, facts, op, target) => {
		const scope = previewRange(facts, op.visibility, op.orgPath);
		if ("error" in scope) return blocked(target, scope.error);
		const members = [...new Set((op.members ?? []).map((m) => m.personId))];
		const visible = members.filter((id) => facts.people.has(id));
		const hidden = members.length - visible.length;
		return {
			status: "ready",
			target,
			diff: [
				...change("清单", null, op.name),
				...change("可见范围", null, scope.range),
				...(visible.length ? change("成员", null, `${visible.length} 人`) : []),
			],
			warning: hidden
				? `${hidden} 人找不到或不在你的查看范围内，不会加入`
				: undefined,
		};
	},
	commit: async (actor, op) => {
		const result = await changeList(actor.id, {
			action: "create",
			name: op.name,
			brief: op.brief,
			root: op.root ?? null,
			visibility: op.visibility,
			orgPath: op.orgPath,
			members: op.members,
		});
		const { added, skipped, addedIds } = result;
		return {
			status: "applied",
			message: `已新建清单「${op.name.trim()}」，加入 ${added} 人${skipped ? `，${skipped} 人不在查看范围内未加入` : ""}`,
			people: addedIds,
			listId: result.list,
			label: op.name.trim(),
			result,
		};
	},
	summarize: (written) =>
		`${COMMAND_LABEL.create_list}${written.map((w) => `「${w.label ?? ""}」`).join("")}`,
});

export const updateList = defineCommand({
	kind: "list_update",
	label: COMMAND_LABEL.list_update,
	module: "sourcing",
	ability: "list:write",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: (channel) => (channel === "ui" ? uiListUpdateOp : listUpdateOp),
	guide:
		"list_update 修改自己创建的清单信息（listId，可选 name、brief、visibility、orgPath，不动关联搜索）",
	refs: (op) => ({ lists: [op.listId], orgs: rangeOrgs(op) }),
	target: (facts, op) => listTarget(facts, op.listId),
	plan: (_actor, facts, op, target) => {
		const list = facts.lists.get(op.listId);
		if (!list) return blocked(target, "找不到这份清单");
		if (!list.isOwner) return blocked(target, "仅清单创建人可以修改清单信息");
		const scope = previewRange(facts, op.visibility, op.orgPath, {
			visibility: list.visibility,
			orgPath: list.orgPath,
		});
		if ("error" in scope) return blocked(target, scope.error);
		const diff = [
			...(op.name !== undefined ? change("名称", list.name, op.name) : []),
			...(op.brief !== undefined
				? change("说明", list.brief || null, op.brief || null)
				: []),
			...change(
				"可见范围",
				rangeLabel(list.visibility, list.orgPath),
				scope.range,
			),
		];
		return {
			status: "ready",
			target,
			diff,
			warning:
				diff.length || op.root !== undefined ? undefined : "清单信息没有变化",
		};
	},
	commit: async (actor, op) => {
		if (
			op.name === undefined &&
			op.brief === undefined &&
			op.visibility === undefined &&
			op.orgPath === undefined &&
			op.root === undefined
		)
			return {
				status: "skipped",
				message: "清单信息没有变化",
				people: [],
				listId: op.listId,
				result: unchanged(op.listId),
			};
		const result = await changeList(actor.id, {
			action: "edit",
			list: op.listId,
			name: op.name,
			brief: op.brief,
			root: op.root,
			visibility: op.visibility,
			orgPath: op.orgPath,
		});
		return {
			status: "applied",
			message: "已更新清单信息",
			people: [],
			listId: op.listId,
			result,
		};
	},
});

export const upsertListMember = defineCommand({
	kind: "list_upsert_member",
	label: COMMAND_LABEL.list_upsert_member,
	module: "sourcing",
	ability: "list:write",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: listUpsertMemberOp,
	ambiguousDraft: AMBIGUOUS_DRAFT.list_upsert_member,
	guide: `list_upsert_member 把一人加入清单或改阶段、清单备注（listId、personId、stage 只能是 ${MEMBER_STAGES.join("、")}、note）`,
	refs: (op) => ({ lists: [op.listId], people: [op.personId] }),
	target: (facts, op) => memberTarget(facts, op.listId, op.personId),
	plan: (actor, facts, op, target) => {
		const refused = memberRefusal(actor, facts.lists.get(op.listId), "edit");
		if (refused) return blocked(target, refused);
		const p = facts.people.get(op.personId);
		if (!p) return blocked(target, "找不到这位人员");
		const current = facts.members.get(memberKey(op.listId, op.personId));
		if (!current)
			return {
				status: "ready",
				target,
				diff: [
					...change("清单成员", null, p.name),
					...change("阶段", null, op.stage ?? DEFAULT_STAGE),
					...change("清单备注", null, op.note || null),
				],
			};
		const diff = [
			...(op.stage ? change("阶段", current.stage, op.stage) : []),
			...(op.note !== undefined
				? change("清单备注", current.note || null, op.note || null)
				: []),
		];
		return {
			status: "ready",
			target,
			diff,
			warning: diff.length ? undefined : "已在清单中，没有变化",
		};
	},
	commit: async (actor, op) => {
		const result = await changeList(actor.id, {
			action: "upsert-member",
			list: op.listId,
			person: op.personId,
			stage: op.stage,
			note: op.note,
		});
		if (!result.added && op.stage === undefined && op.note === undefined)
			return {
				status: "skipped",
				message: "已在清单中，没有变化",
				people: [],
				listId: op.listId,
				result,
			};
		return {
			status: "applied",
			message: result.added ? "已加入清单" : "已更新清单成员",
			people: [op.personId],
			listId: op.listId,
			result,
		};
	},
});

export const addListPeople = defineCommand({
	kind: "list_add_people",
	label: COMMAND_LABEL.list_add_people,
	module: "sourcing",
	ability: "list:write",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: listAddPeopleOp,
	guide: "list_add_people 把多人加入清单（listId、people）",
	refs: (op) => ({ lists: [op.listId], people: op.people }),
	target: (facts, op) => listTarget(facts, op.listId),
	plan: (actor, facts, op, target) => {
		const refused = memberRefusal(actor, facts.lists.get(op.listId), "edit");
		if (refused) return blocked(target, refused);
		const people = [...new Set(op.people)];
		const visible = people.filter((id) => facts.people.has(id));
		const fresh = visible.filter(
			(id) => !facts.members.has(memberKey(op.listId, id)),
		);
		const notes = [
			people.length - visible.length &&
				`${people.length - visible.length} 人找不到或不在你的查看范围内`,
			visible.length - fresh.length &&
				`${visible.length - fresh.length} 人已在清单中`,
		].filter(Boolean);
		return {
			status: "ready",
			target,
			diff: fresh.length ? change("新增成员", null, `${fresh.length} 人`) : [],
			warning: notes.length ? notes.join("，") : undefined,
		};
	},
	commit: async (actor, op) => {
		const result = await changeList(actor.id, {
			action: "add",
			list: op.listId,
			people: op.people,
		});
		const { added, existing, skipped, addedIds } = result;
		return {
			status: added ? "applied" : "skipped",
			message: `加入 ${added} 人${existing ? `，${existing} 人已在清单中` : ""}${skipped ? `，${skipped} 人不在查看范围内` : ""}`,
			people: addedIds,
			listId: op.listId,
			result,
		};
	},
});

export const removeListMember = defineCommand({
	kind: "list_remove_member",
	label: COMMAND_LABEL.list_remove_member,
	module: "sourcing",
	ability: "list:write",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: listRemoveMemberOp,
	ambiguousDraft: AMBIGUOUS_DRAFT.list_remove_member,
	guide: "list_remove_member 把一人移出清单（listId、personId）",
	refs: (op) => ({ lists: [op.listId], people: [op.personId] }),
	target: (facts, op) => memberTarget(facts, op.listId, op.personId),
	plan: (actor, facts, op, target) => {
		const refused = memberRefusal(actor, facts.lists.get(op.listId), "remove");
		if (refused) return blocked(target, refused);
		const p = facts.people.get(op.personId);
		if (!p || !facts.members.has(memberKey(op.listId, op.personId)))
			return blocked(target, "这位人员不在清单中");
		return {
			status: "ready",
			target,
			diff: change("清单成员", p.name, null),
		};
	},
	commit: async (actor, op) => {
		const result = await changeList(actor.id, {
			action: "remove",
			list: op.listId,
			person: op.personId,
		});
		return {
			status: "applied",
			message: "已移出清单",
			people: [op.personId],
			listId: op.listId,
			result,
		};
	},
});

export const setListStatus = defineCommand({
	kind: "list_set_status",
	label: COMMAND_LABEL.list_set_status,
	module: "sourcing",
	ability: "list:write",
	effect: "mutate",
	channels: ["ui", "copilot", "mcp"],
	input: listSetStatusOp,
	guide:
		"list_set_status 归档或恢复自己创建的清单（listId、status active|archived）",
	refs: (op) => ({ lists: [op.listId] }),
	target: (facts, op) => listTarget(facts, op.listId),
	plan: (_actor, facts, op, target) => {
		const list = facts.lists.get(op.listId);
		if (!list) return blocked(target, "找不到这份清单");
		if (!list.isOwner) return blocked(target, "仅清单创建人可以归档或恢复");
		const diff = change(
			"状态",
			LIST_STATUS_LABEL[list.status],
			LIST_STATUS_LABEL[op.status],
		);
		return {
			status: "ready",
			target,
			diff,
			warning: diff.length ? undefined : "清单已经是这个状态",
		};
	},
	commit: async (actor, op) => {
		const result = await changeList(actor.id, {
			action: "status",
			list: op.listId,
			status: op.status,
		});
		return {
			status: "applied",
			message: `清单已${op.status === "archived" ? "归档" : "恢复"}`,
			people: [],
			listId: op.listId,
			result,
		};
	},
});

export const deleteList = defineCommand({
	kind: "delete_list",
	label: COMMAND_LABEL.delete_list,
	module: "sourcing",
	ability: "list:write",
	effect: "destructive",
	channels: ["ui"],
	input: deleteListOp,
	commit: async (actor, op) => ({
		status: "applied",
		message: "清单已删除",
		people: [],
		listId: op.listId,
		result: await changeList(actor.id, { action: "delete", list: op.listId }),
	}),
});

export const SOURCING_COMMANDS = {
	create_list: createList,
	list_update: updateList,
	list_upsert_member: upsertListMember,
	list_add_people: addListPeople,
	list_remove_member: removeListMember,
	list_set_status: setListStatus,
	delete_list: deleteList,
};
