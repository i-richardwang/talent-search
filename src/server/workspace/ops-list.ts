import "@tanstack/react-start/server-only";
import { orgName, orgPathOf } from "#/lib/org";
import {
	DEFAULT_STAGE,
	LIST_STATUS_LABEL,
	type ListVisibility,
	MEMBER_STAGES,
	validateListRange,
} from "#/lib/sourcing-list";
import { WORKSPACE_OP_LABEL } from "#/lib/workspace-ops";
import { type Actor, deniedReason } from "../access";
import { changeList } from "../sourcing-lists";
import {
	blocked,
	change,
	type Facts,
	type ListFact,
	memberKey,
	type OpHandler,
	personLabel,
} from "./ops-types";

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

function listRefusal(
	actor: Actor,
	list: ListFact | undefined,
	need: "edit" | "remove",
): string | null {
	if (!list) return "找不到这份清单";
	if (list.status !== "active") return "清单已归档，请先恢复";
	if (need === "remove")
		return list.canRemoveMembers ? null : "仅清单创建人或管理员可移出成员";
	return list.canEditMembers &&
		(list.isOwner || actor.abilities["list:collaborate"])
		? null
		: deniedReason("list:collaborate");
}

const listTarget = (facts: Facts, listId: string) => {
	const list = facts.lists.get(listId);
	return list ? `「${list.name}」` : "清单";
};

const memberTarget = (facts: Facts, listId: string, personId: string) => {
	const p = facts.people.get(personId);
	return `${listTarget(facts, listId)} · ${p ? personLabel(p) : personId}`;
};

export const createListHandler: OpHandler<"create_list"> = {
	ability: "list:write",
	guide:
		"create_list 新建清单（name、brief、visibility private|org、orgPath，可带 members[{personId,stage,note}]；默认仅自己可见）",
	refs: (op) => ({
		people: (op.members ?? []).map((m) => m.personId),
		orgs: op.visibility === "org" && op.orgPath ? [orgPathOf(op.orgPath)] : [],
	}),
	target: (_facts, op) => `新清单「${op.name}」`,
	preview: (_actor, facts, op, target) => {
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
	apply: async (actor, op) => {
		const { list, added, skipped, addedIds } = await changeList(actor.id, {
			action: "create",
			name: op.name,
			brief: op.brief,
			root: null,
			visibility: op.visibility,
			orgPath: op.orgPath,
			members: op.members,
		});
		return {
			status: "applied",
			message: `已新建清单「${op.name.trim()}」，加入 ${added} 人${skipped ? `，${skipped} 人不在查看范围内未加入` : ""}`,
			people: addedIds,
			listId: list,
			label: op.name.trim(),
		};
	},
	summarize: (written) =>
		`${WORKSPACE_OP_LABEL.create_list}${written.map((w) => `「${w.label ?? ""}」`).join("")}`,
};

export const listUpdateHandler: OpHandler<"list_update"> = {
	ability: "list:write",
	guide:
		"list_update 修改自己创建的清单信息（listId，可选 name、brief、visibility、orgPath，不动关联搜索）",
	refs: (op) => ({
		lists: [op.listId],
		orgs: op.visibility === "org" && op.orgPath ? [orgPathOf(op.orgPath)] : [],
	}),
	target: (facts, op) => listTarget(facts, op.listId),
	preview: (_actor, facts, op, target) => {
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
			warning: diff.length ? undefined : "清单信息没有变化",
		};
	},
	apply: async (actor, op) => {
		if (
			op.name === undefined &&
			op.brief === undefined &&
			op.visibility === undefined &&
			op.orgPath === undefined
		)
			return {
				status: "skipped",
				message: "清单信息没有变化",
				people: [],
				listId: op.listId,
			};
		await changeList(actor.id, {
			action: "edit",
			list: op.listId,
			name: op.name,
			brief: op.brief,
			visibility: op.visibility,
			orgPath: op.orgPath,
		});
		return {
			status: "applied",
			message: "已更新清单信息",
			people: [],
			listId: op.listId,
		};
	},
};

export const listUpsertMemberHandler: OpHandler<"list_upsert_member"> = {
	ability: "list:write",
	guide: `list_upsert_member 把一人加入清单或改阶段、清单备注（listId、personId、stage 只能是 ${MEMBER_STAGES.join("、")}、note）`,
	refs: (op) => ({ lists: [op.listId], people: [op.personId] }),
	target: (facts, op) => memberTarget(facts, op.listId, op.personId),
	preview: (actor, facts, op, target) => {
		const list = facts.lists.get(op.listId);
		const p = facts.people.get(op.personId);
		const refused = listRefusal(actor, list, "edit");
		if (refused) return blocked(target, refused);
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
	apply: async (actor, op) => {
		const { added } = await changeList(actor.id, {
			action: "upsert-member",
			list: op.listId,
			person: op.personId,
			stage: op.stage,
			note: op.note,
		});
		if (!added && op.stage === undefined && op.note === undefined)
			return {
				status: "skipped",
				message: "已在清单中，没有变化",
				people: [],
				listId: op.listId,
			};
		return {
			status: "applied",
			message: added ? "已加入清单" : "已更新清单成员",
			people: [op.personId],
			listId: op.listId,
		};
	},
};

export const listAddPeopleHandler: OpHandler<"list_add_people"> = {
	ability: "list:write",
	guide: "list_add_people 把多人加入清单（listId、people）",
	refs: (op) => ({ lists: [op.listId], people: op.people }),
	target: (facts, op) => listTarget(facts, op.listId),
	preview: (actor, facts, op, target) => {
		const list = facts.lists.get(op.listId);
		const refused = listRefusal(actor, list, "edit");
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
	apply: async (actor, op) => {
		const { added, existing, skipped, addedIds } = await changeList(actor.id, {
			action: "add",
			list: op.listId,
			people: op.people,
		});
		return {
			status: added ? "applied" : "skipped",
			message: `加入 ${added} 人${existing ? `，${existing} 人已在清单中` : ""}${skipped ? `，${skipped} 人不在查看范围内` : ""}`,
			people: addedIds,
			listId: op.listId,
		};
	},
};

export const listRemoveMemberHandler: OpHandler<"list_remove_member"> = {
	ability: "list:write",
	guide: "list_remove_member 把一人移出清单（listId、personId）",
	refs: (op) => ({ lists: [op.listId], people: [op.personId] }),
	target: (facts, op) => memberTarget(facts, op.listId, op.personId),
	preview: (actor, facts, op, target) => {
		const list = facts.lists.get(op.listId);
		const p = facts.people.get(op.personId);
		const refused = listRefusal(actor, list, "remove");
		if (refused) return blocked(target, refused);
		if (!p || !facts.members.has(memberKey(op.listId, op.personId)))
			return blocked(target, "这位人员不在清单中");
		return {
			status: "ready",
			target,
			diff: change("清单成员", p.name, null),
		};
	},
	apply: async (actor, op) => {
		await changeList(actor.id, {
			action: "remove",
			list: op.listId,
			person: op.personId,
		});
		return {
			status: "applied",
			message: "已移出清单",
			people: [op.personId],
			listId: op.listId,
		};
	},
};

export const listSetStatusHandler: OpHandler<"list_set_status"> = {
	ability: "list:write",
	guide:
		"list_set_status 归档或恢复自己创建的清单（listId、status active|archived）",
	refs: (op) => ({ lists: [op.listId] }),
	target: (facts, op) => listTarget(facts, op.listId),
	preview: (_actor, facts, op, target) => {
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
	apply: async (actor, op) => {
		await changeList(actor.id, {
			action: "status",
			list: op.listId,
			status: op.status,
		});
		return {
			status: "applied",
			message: `清单已${op.status === "archived" ? "归档" : "恢复"}`,
			people: [],
			listId: op.listId,
		};
	},
};
