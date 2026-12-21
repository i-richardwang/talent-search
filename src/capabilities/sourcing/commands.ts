import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { orgName } from "#/kernel/org";
import {
	LIST_STATUS_LABEL,
	type ListVisibility,
	MEMBER_STAGES,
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
import { asReader } from "#/platform/db/snapshot";
import { personLabelIn } from "../people/cards";
import { defineCommand } from "../registry";
import { change, targeting } from "../verdict";
import { changeListIn, type ListChange } from "./lists";

/** 界面逐条提交拿到的结果：清单编号与成员增减的人数。 */
const countsOf = ({
	list,
	added,
	existing,
	skipped,
	addedIds,
}: ListChange) => ({
	list,
	added,
	existing,
	skipped,
	addedIds,
});

function rangeLabel(range: {
	visibility: ListVisibility;
	orgPath: string | null;
}) {
	return range.visibility === "org" && range.orgPath
		? `${orgName(range.orgPath)} 内共享`
		: "仅自己可见";
}

const NO_LIST = "清单";
const named = (name: string) => `「${name}」`;

/** 操作对象先按能看到的清单名写；清单找不到时业务函数会拒绝，对象就只是「清单」。 */
async function listTarget(c: PoolClient, account: string, listId: string) {
	const {
		rows: [list],
	} = await asReader(c, account, () =>
		c.query<{ name: string }>("select name from sourcing_list where id=$1", [
			listId,
		]),
	);
	return list ? named(list.name) : NO_LIST;
}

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
	execute: (tx, actor, op) => {
		const target = `新清单${named(op.name)}`;
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			const { added, skipped, addedIds, detail } = changed;
			return {
				status: "applied",
				target,
				diff: [
					...change("清单", null, op.name),
					...(detail.kind === "create_list"
						? change("可见范围", null, rangeLabel(detail.range))
						: []),
					...(added ? change("成员", null, `${added} 人`) : []),
				],
				warning: skipped
					? `${skipped} 人找不到或不在你的查看范围内，不会加入`
					: undefined,
				message: `已新建清单${named(op.name)}，加入 ${added} 人${skipped ? `，${skipped} 人不在查看范围内未加入` : ""}`,
				people: addedIds,
				listId: changed.list,
				label: op.name,
				result: countsOf(changed),
			};
		});
	},
	summarize: (written) =>
		`${COMMAND_LABEL.create_list}${written.map((w) => named(w.label ?? "")).join("")}`,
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
	execute: async (tx, actor, op) => {
		const target = await listTarget(tx, actor.id, op.listId);
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			const { detail } = changed;
			const diff =
				detail.kind === "list_update"
					? [
							...change("名称", detail.before.name, detail.after.name),
							...change(
								"说明",
								detail.before.brief || null,
								detail.after.brief || null,
							),
							...change(
								"可见范围",
								rangeLabel(detail.before),
								rangeLabel(detail.after),
							),
						]
					: [];
			return {
				status: changed.changed ? "applied" : "skipped",
				target,
				diff,
				message: changed.changed ? "已更新清单信息" : "清单信息没有变化",
				people: [],
				listId: op.listId,
				result: countsOf(changed),
			};
		});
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
	execute: async (tx, actor, op) => {
		const person = await personLabelIn(tx, actor.id, op.personId);
		const target = `${await listTarget(tx, actor.id, op.listId)} · ${person}`;
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			const { detail } = changed;
			const member = detail.kind === "list_upsert_member" ? detail : null;
			const diff = !member
				? []
				: member.before
					? [
							...change("阶段", member.before.stage, member.after.stage),
							...change(
								"清单备注",
								member.before.note || null,
								member.after.note || null,
							),
						]
					: [
							...change("清单成员", null, person),
							...change("阶段", null, member.after.stage),
							...change("清单备注", null, member.after.note || null),
						];
			return {
				status: changed.changed ? "applied" : "skipped",
				target,
				diff,
				message: changed.added
					? "已加入清单"
					: changed.changed
						? "已更新清单成员"
						: "已在清单中，没有变化",
				people: changed.changed ? [op.personId] : [],
				listId: op.listId,
				result: countsOf(changed),
			};
		});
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
	execute: async (tx, actor, op) => {
		const target = await listTarget(tx, actor.id, op.listId);
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			const { added, existing, skipped, addedIds } = changed;
			const notes = [
				skipped && `${skipped} 人找不到或不在你的查看范围内`,
				existing && `${existing} 人已在清单中`,
			].filter(Boolean);
			return {
				status: added ? "applied" : "skipped",
				target,
				diff: added ? change("新增成员", null, `${added} 人`) : [],
				warning: notes.length ? notes.join("，") : undefined,
				message: `加入 ${added} 人${existing ? `，${existing} 人已在清单中` : ""}${skipped ? `，${skipped} 人不在查看范围内` : ""}`,
				people: addedIds,
				listId: op.listId,
				result: countsOf(changed),
			};
		});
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
	execute: async (tx, actor, op) => {
		const person = await personLabelIn(tx, actor.id, op.personId);
		const target = `${await listTarget(tx, actor.id, op.listId)} · ${person}`;
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			return {
				status: "applied",
				target,
				diff: change("清单成员", person, null),
				message: "已移出清单",
				people: [op.personId],
				listId: op.listId,
				result: countsOf(changed),
			};
		});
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
	execute: async (tx, actor, op) => {
		const target = await listTarget(tx, actor.id, op.listId);
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			const { detail } = changed;
			return {
				status: changed.changed ? "applied" : "skipped",
				target,
				diff:
					detail.kind === "list_set_status"
						? change(
								"状态",
								LIST_STATUS_LABEL[detail.before],
								LIST_STATUS_LABEL[op.status],
							)
						: [],
				message: changed.changed
					? `清单已${op.status === "archived" ? "归档" : "恢复"}`
					: "清单已经是这个状态",
				people: [],
				listId: op.listId,
				result: countsOf(changed),
			};
		});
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
	execute: async (tx, actor, op) => {
		const target = await listTarget(tx, actor.id, op.listId);
		return targeting(target, async () => {
			const changed = await changeListIn(tx, actor.id, op);
			return {
				status: "applied",
				target,
				diff: change("清单", changed.name, null),
				message: "清单已删除",
				people: [],
				listId: op.listId,
				label: changed.name,
				result: countsOf(changed),
			};
		});
	},
	summarize: (written) =>
		`${COMMAND_LABEL.delete_list}${written.map((w) => named(w.label ?? "")).join("")}`,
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
