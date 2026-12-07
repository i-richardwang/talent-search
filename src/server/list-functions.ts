import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { listMutation, memberFilter } from "#/lib/sourcing-list";
import { organizations } from "./accounts";
import { authenticated, requireAbility } from "./auth-functions";
import {
	changeList,
	homeLists,
	listBoard,
	listExportRows,
	listLists,
	searchChoices,
} from "./sourcing-lists";

const board = memberFilter.extend({ list: z.uuid() });
export const loadLists = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => listLists(context.viewer.id));
export const loadHomeLists = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => homeLists(context.viewer.id));
export const loadChoices = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => searchChoices(context.viewer.id));
export const saveList = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator(listMutation)
	.handler(({ context, data }) => changeList(context.viewer.id, data));
export const loadListBoard = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(
		board.extend({
			page: z.int().positive(),
			board: z.boolean().optional(),
		}),
	)
	.handler(({ context, data }) =>
		listBoard(context.viewer.id, data.list, data, data.page, data.board),
	);
export const exportMembers = createServerFn({ method: "POST" })
	.middleware([requireAbility("export:run")])
	.validator(board)
	.handler(({ context, data }) =>
		listExportRows(context.viewer.id, data.list, data),
	);
export const loadListOrganizations = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => organizations(context.viewer.id));
