import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { withReadSnapshot } from "#/db/snapshot";
import { listMutation, memberFilter } from "#/lib/sourcing-list";
import { authenticated } from "./auth-functions";
import {
	changeList,
	listBoard,
	listExportRows,
	ownLists,
	searchChoices,
} from "./sourcing-lists";

const board = memberFilter.extend({ list: z.uuid() });
export const loadLists = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.handler(({ context }) => ownLists(context.viewer.id));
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
export const isListMember = createServerFn({ method: "GET" })
	.middleware([authenticated])
	.validator(z.object({ list: z.uuid(), person: z.string().min(1).max(64) }))
	.handler(({ context, data }) =>
		withReadSnapshot({ account: context.viewer.id }, async (c) =>
			Boolean(
				(
					await c.query(
						"select 1 from sourcing_list_member where list_id=$1 and person_id=$2",
						[data.list, data.person],
					)
				).rowCount,
			),
		),
	);
