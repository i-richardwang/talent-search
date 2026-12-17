import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { runCommand } from "#/capabilities/executor";
import {
	homeLists,
	listBoard,
	listLists,
	searchChoices,
} from "#/capabilities/sourcing/lists";
import { memberFilter } from "#/kernel/sourcing-list";
import {
	type SourcingCommandKind,
	sourcingCommand,
} from "#/kernel/workspace-ops";
import { requireAbility } from "./auth-functions";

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
	.validator(sourcingCommand)
	.handler(({ context, data }) =>
		runCommand<SourcingCommandKind>(context.viewer, "ui", data),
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
