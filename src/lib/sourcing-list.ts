import { z } from "zod";
import { followFilter, intentFilter } from "#/lib/candidates";
import { orgPathOf } from "#/lib/org";
import { PEOPLE_BATCH_MAX } from "#/lib/paging";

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
	"已推荐",
	"暂不考虑",
] as const;
export type MemberStage = (typeof MEMBER_STAGES)[number];
export const DEFAULT_STAGE: MemberStage = MEMBER_STAGES[0];
export const MEMBER_NOTE_MAX = 500;
export const LIST_SORT = z.enum(["added", "follow", "recent"]);
export type ListSort = z.infer<typeof LIST_SORT>;

export const personIdSchema = z.string().min(1).max(64);
export const listIdSchema = z.uuid();
export const listNameSchema = z.string().trim().min(1).max(80);
export const listBriefSchema = z.string().trim().max(1000);
export const listVisibilitySchema = z.enum(LIST_VISIBILITIES);
export const listOrgPathSchema = z.string().trim().max(500).nullable();
export const memberStageSchema = z.enum(MEMBER_STAGES);
export const memberNoteSchema = z.string().trim().max(MEMBER_NOTE_MAX);

const people = z.array(personIdSchema).max(PEOPLE_BATCH_MAX);
const root = personIdSchema.nullable();

export const memberEntry = z.object({
	personId: personIdSchema,
	stage: memberStageSchema.optional(),
	note: memberNoteSchema.optional(),
});
export type MemberEntry = z.infer<typeof memberEntry>;

export type ListRangeCheck =
	| { ok: true; visibility: ListVisibility; orgPath: string | null }
	| { ok: false; error: string };

/** 校验清单可见范围与共享组织，预检与落库共用同一口径。 */
export function validateListRange(
	inputVisibility: ListVisibility | undefined,
	inputOrgPath: string | null | undefined,
	isOrgAllowed: (org: string) => boolean,
	current?: { visibility: ListVisibility; orgPath: string | null },
): ListRangeCheck {
	if (current && inputVisibility === undefined && inputOrgPath === undefined)
		return {
			ok: true,
			visibility: current.visibility,
			orgPath: current.orgPath,
		};
	const visibility = inputVisibility ?? "private";
	if (visibility === "private") {
		if (inputOrgPath?.trim())
			return { ok: false, error: "私有清单不能指定共享组织" };
		return { ok: true, visibility: "private", orgPath: null };
	}
	const org = inputOrgPath ? orgPathOf(inputOrgPath) : "";
	if (!org) return { ok: false, error: "请选择共享组织" };
	if (!isOrgAllowed(org)) return { ok: false, error: "请选择权限范围内的组织" };
	return { ok: true, visibility: "org", orgPath: org };
}

/**
 * 能否改动一份清单的成员：预检与落库共用同一口径。
 * 非创建人移出成员须是管理员，其他改动须有共享清单协作权限；归档清单一律先恢复。
 */
export function memberChangeRefusal(
	list: { status: ListStatus; isOwner: boolean } | undefined,
	viewer: { admin: boolean; collaborate: boolean },
	change: "edit" | "remove",
): string | null {
	if (!list) return "找不到这份清单";
	if (!list.isOwner) {
		if (change === "remove" && !viewer.admin)
			return "仅清单创建人或管理员可移出成员";
		if (!viewer.collaborate) return "只读账号无法修改共享清单成员";
	}
	if (list.status !== "active") return "请先恢复清单";
	return null;
}

export const listMutation = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("create"),
		name: listNameSchema,
		brief: listBriefSchema,
		root,
		visibility: listVisibilitySchema.optional(),
		orgPath: listOrgPathSchema.optional(),
		people: people.default([]),
		members: z.array(memberEntry).max(PEOPLE_BATCH_MAX).optional(),
	}),
	z.object({
		action: z.literal("edit"),
		list: listIdSchema,
		name: listNameSchema.optional(),
		brief: listBriefSchema.optional(),
		root: root.optional(),
		visibility: listVisibilitySchema.optional(),
		orgPath: listOrgPathSchema.optional(),
	}),
	z.object({
		action: z.literal("status"),
		list: listIdSchema,
		status: z.enum(LIST_STATUSES),
	}),
	z.object({ action: z.literal("delete"), list: listIdSchema }),
	z.object({ action: z.literal("link"), list: listIdSchema, root }),
	z.object({ action: z.literal("add"), list: listIdSchema, people }),
	z.object({
		action: z.literal("stage"),
		list: listIdSchema,
		person: personIdSchema,
		stage: memberStageSchema,
	}),
	z.object({
		action: z.literal("note"),
		list: listIdSchema,
		person: personIdSchema,
		note: memberNoteSchema,
	}),
	z.object({
		action: z.literal("upsert-member"),
		list: listIdSchema,
		person: personIdSchema,
		stage: memberStageSchema.optional(),
		note: memberNoteSchema.optional(),
	}),
	z.object({
		action: z.literal("remove"),
		list: listIdSchema,
		person: personIdSchema,
	}),
]);
export type ListMutation = z.input<typeof listMutation>;

export const memberFilter = z.object({
	q: z.string().max(64).default(""),
	type: z.enum(["在职员工", "外部候选人"]).optional(),
	owner: personIdSchema.optional(),
	intent: intentFilter.optional(),
	stage: memberStageSchema.optional(),
	follow: followFilter.optional(),
	sort: LIST_SORT.optional(),
	today: z.iso.date().optional(),
});
export type MemberFilter = z.infer<typeof memberFilter>;
