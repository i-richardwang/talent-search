import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { runCommand } from "#/capabilities/executor";
import {
	homeLists,
	listBoard,
	listLists,
	searchChoices,
} from "#/capabilities/sourcing/lists";
import { listMutation, memberFilter } from "#/kernel/sourcing-list";
import type { OpOf } from "#/kernel/workspace-ops";
import { requireAbility } from "./auth-functions";

/** 界面上的清单动作逐一对应到寻访清单命令，与助手、外部令牌走同一份声明。 */
function listCommandOf(
	m: z.output<typeof listMutation>,
): OpOf<
	| "create_list"
	| "list_update"
	| "list_set_status"
	| "delete_list"
	| "list_add_people"
	| "list_upsert_member"
	| "list_remove_member"
> {
	switch (m.action) {
		case "create":
			return {
				kind: "create_list",
				name: m.name,
				brief: m.brief,
				root: m.root,
				visibility: m.visibility,
				orgPath: m.orgPath,
				members: [
					...m.people.map((personId) => ({ personId })),
					...(m.members ?? []),
				],
			};
		case "edit":
			return {
				kind: "list_update",
				listId: m.list,
				name: m.name,
				brief: m.brief,
				root: m.root,
				visibility: m.visibility,
				orgPath: m.orgPath,
			};
		case "link":
			return { kind: "list_update", listId: m.list, root: m.root };
		case "status":
			return {
				kind: "list_set_status",
				listId: m.list,
				status: m.status,
			};
		case "delete":
			return { kind: "delete_list", listId: m.list };
		case "add":
			return {
				kind: "list_add_people",
				listId: m.list,
				people: m.people,
			};
		case "stage":
			return {
				kind: "list_upsert_member",
				listId: m.list,
				personId: m.person,
				stage: m.stage,
			};
		case "note":
			return {
				kind: "list_upsert_member",
				listId: m.list,
				personId: m.person,
				note: m.note,
			};
		case "upsert-member":
			return {
				kind: "list_upsert_member",
				listId: m.list,
				personId: m.person,
				stage: m.stage,
				note: m.note,
			};
		case "remove":
			return {
				kind: "list_remove_member",
				listId: m.list,
				personId: m.person,
			};
	}
}

const board = memberFilter.extend({ list: z.uuid() });
export const loadLists = createServerFn({ method: "GET" })
	.middleware([requireAbility("list:read")])
	.handler(({ context }) => listLists(context.viewer.id));
export const loadHomeLists = createServerFn({ method: "GET" })
	.middleware([requireAbility("list:read")])
	.handler(({ context }) => homeLists(context.viewer.id));
export const loadChoices = createServerFn({ method: "GET" })
	.middleware([requireAbility("list:read")])
	.handler(({ context }) => searchChoices(context.viewer.id));
export const saveList = createServerFn({ method: "POST" })
	.middleware([requireAbility("list:write")])
	.validator(listMutation)
	.handler(({ context, data }) =>
		runCommand(context.viewer, "ui", listCommandOf(data)),
	);
export const loadListBoard = createServerFn({ method: "GET" })
	.middleware([requireAbility("list:read")])
	.validator(
		board.extend({
			page: z.int().positive(),
			board: z.boolean().optional(),
		}),
	)
	.handler(({ context, data }) =>
		listBoard(context.viewer.id, data.list, data, data.page, data.board),
	);
