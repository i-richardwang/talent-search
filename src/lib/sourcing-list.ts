import { z } from "zod";
import { EXPORT_MAX } from "#/lib/export";
import { followFilter, intentFilter } from "#/lib/talent-pool";

export const LIST_STATUSES = ["active", "archived"] as const;
export type ListStatus = (typeof LIST_STATUSES)[number];
export const LIST_STATUS_LABEL: Record<ListStatus, string> = {
	active: "进行中",
	archived: "已归档",
};
export const LIST_VISIBILITIES = ["private", "org"] as const;
export type ListVisibility = (typeof LIST_VISIBILITIES)[number];
export const MEMBER_STAGES = [
	"待评估",
	"跟进中",
	"已推进",
	"暂不考虑",
] as const;
export type MemberStage = (typeof MEMBER_STAGES)[number];
export const LIST_SORT = z.enum(["added", "follow", "recent"]);
export type ListSort = z.infer<typeof LIST_SORT>;

export function emptyStageCounts(): Record<MemberStage, number> {
	return {
		待评估: 0,
		跟进中: 0,
		已推进: 0,
		暂不考虑: 0,
	};
}

const key = z.string().min(1).max(64);
const list = z.uuid();
const people = z.array(key).max(EXPORT_MAX);
const root = key.nullable();
const visibility = z.enum(LIST_VISIBILITIES).optional();
const orgPath = z.string().trim().max(500).nullable().optional();
const fields = {
	name: z.string().trim().min(1).max(80),
	brief: z.string().trim().max(1000),
	root,
	visibility,
	orgPath,
};

export const listMutation = z.discriminatedUnion("action", [
	z.object({ action: z.literal("create"), ...fields, people }),
	z.object({ action: z.literal("edit"), list, ...fields }),
	z.object({
		action: z.literal("status"),
		list,
		status: z.enum(LIST_STATUSES),
	}),
	z.object({ action: z.literal("delete"), list }),
	z.object({ action: z.literal("link"), list, root }),
	z.object({ action: z.literal("add"), list, people }),
	z.object({
		action: z.literal("stage"),
		list,
		person: key,
		stage: z.enum(MEMBER_STAGES),
	}),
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
	owner: z.string().min(1).max(64).optional(),
	intent: intentFilter.optional(),
	stage: z.enum(MEMBER_STAGES).optional(),
	follow: followFilter.optional(),
	sort: LIST_SORT.optional(),
	today: z.iso.date().optional(),
});
export type MemberFilter = z.infer<typeof memberFilter>;
