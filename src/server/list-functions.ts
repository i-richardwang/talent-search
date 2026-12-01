import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { listMutation, memberFilter } from "#/lib/sourcing-list";
import { authenticated } from "./auth-functions";
import {
	changeList,
	homeLists,
	listBoard,
	listExportRows,
	ownLists,
	searchChoices,
} from "./sourcing-lists";

const board = memberFilter.extend({ list: z.uuid() });
export const loadLists = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => ownLists(context.viewer.id));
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
	.validator(board.extend({ page: z.int().positive() }))
	.handler(({ context, data }) =>
		listBoard(context.viewer.id, data.list, data, data.page),
	);
export const exportMembers = createServerFn({ method: "POST" })
	.middleware([authenticated])
	.validator(board)
	.handler(({ context, data }) =>
		listExportRows(context.viewer.id, data.list, data),
	);
