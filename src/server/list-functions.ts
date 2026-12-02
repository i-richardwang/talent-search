import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { listMutation, memberFilter } from "#/lib/sourcing-list";
import { organizations } from "./accounts";
import { authenticated } from "./auth-functions";
import {
	changeList,
	homeLists,
	listBoard,
	listExportRows,
	listLists,
	searchChoices,
} from "./sourcing-lists";

const day = z.iso.date().optional();
const board = memberFilter.extend({ list: z.uuid() });
export const loadLists = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(day)
	.handler(({ context, data }) => listLists(context.viewer.id, data));
export const loadHomeLists = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(day)
	.handler(({ context, data }) => homeLists(context.viewer.id, data));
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
	.middleware([authenticated])
	.validator(board)
	.handler(({ context, data }) =>
		listExportRows(context.viewer.id, data.list, data),
	);
export const loadListOrganizations = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => organizations(context.viewer.id));
