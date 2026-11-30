import { z } from "zod";

import { EXPORT_MAX } from "#/lib/export-limit";

const key = z.string().min(1).max(64);
const list = z.uuid();
const people = z.array(key).max(EXPORT_MAX);
const root = key.nullable();
const fields = {
	name: z.string().trim().min(1).max(80),
	brief: z.string().trim().max(1000),
	root,
};
const listStatus = z.enum(["active", "archived"]);
export const listMutation = z.discriminatedUnion("action", [
	z.object({ action: z.literal("create"), ...fields, people }),
	z.object({ action: z.literal("edit"), list, ...fields }),
	z.object({ action: z.literal("status"), list, status: listStatus }),
	z.object({ action: z.literal("delete"), list }),
	z.object({ action: z.literal("link"), list, root }),
	z.object({ action: z.literal("add"), list, people }),
	z.object({
		action: z.literal("note"),
		list,
		person: key,
		note: z.string().trim().max(500),
	}),
	z.object({ action: z.literal("remove"), list, person: key }),
]);
export type ListMutation = z.infer<typeof listMutation>;
export const memberFilter = z.object({
	q: z.string().max(64).default(""),
	type: z.enum(["在职员工", "外部候选人"]).optional(),
});
