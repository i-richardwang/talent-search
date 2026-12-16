import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { listMutation, memberFilter } from "#/lib/sourcing-list";
import { requireAbility } from "./auth-functions";
import {
	changeList,
	homeLists,
	listBoard,
	listLists,
	searchChoices,
} from "./sourcing-lists";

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
	.handler(({ context, data }) => changeList(context.viewer.id, data));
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
