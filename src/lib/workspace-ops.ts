import { z } from "zod";
import { touchSchema } from "#/ingestion/touch";
import { ownerMutation, touchTakeover } from "#/lib/candidates";
import { PEOPLE_BATCH_MAX } from "#/lib/paging";
import {
	LIST_STATUSES,
	listBriefSchema,
	listIdSchema,
	listNameSchema,
	listOrgPathSchema,
	listVisibilitySchema,
	memberEntry,
	memberNoteSchema,
	memberStageSchema,
	personIdSchema,
} from "#/lib/sourcing-list";

/**
 * 工作台写操作的唯一契约。删除外部资料、删除整份清单、删除联系记录与账号管理
 * 刻意不在联合类型里：这些动作不能经由工作台或外部令牌表达。
 */
export const WORKSPACE_OPS_MAX = 50;

const reviseTouchOp = z.object({
	kind: z.literal("revise_touch"),
	touchId: z.int().positive(),
	touch: touchSchema,
});

const createListOp = z.object({
	kind: z.literal("create_list"),
	name: listNameSchema,
	brief: listBriefSchema.default(""),
	visibility: listVisibilitySchema.optional(),
	orgPath: listOrgPathSchema.optional(),
	members: z.array(memberEntry).max(PEOPLE_BATCH_MAX).optional(),
});

const listUpdateOp = z.object({
	kind: z.literal("list_update"),
	listId: listIdSchema,
	name: listNameSchema.optional(),
	brief: listBriefSchema.optional(),
	visibility: listVisibilitySchema.optional(),
	orgPath: listOrgPathSchema.optional(),
});

const listUpsertMemberOp = z.object({
	kind: z.literal("list_upsert_member"),
	listId: listIdSchema,
	personId: personIdSchema,
	stage: memberStageSchema.optional(),
	note: memberNoteSchema.optional(),
});

const listAddPeopleOp = z.object({
	kind: z.literal("list_add_people"),
	listId: listIdSchema,
	people: z.array(personIdSchema).min(1).max(PEOPLE_BATCH_MAX),
});

const listRemoveMemberOp = z.object({
	kind: z.literal("list_remove_member"),
	listId: listIdSchema,
	personId: personIdSchema,
});

const listSetStatusOp = z.object({
	kind: z.literal("list_set_status"),
	listId: listIdSchema,
	status: z.enum(LIST_STATUSES),
});

const sharedOps = [
	reviseTouchOp,
	createListOp,
	listUpdateOp,
	listUpsertMemberOp,
	listAddPeopleOp,
	listRemoveMemberOp,
	listSetStatusOp,
] as const;

export const workspaceOp = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("record_touch"),
		personId: personIdSchema,
		touch: touchSchema,
		takeover: touchTakeover.optional(),
	}),
	...sharedOps,
	z.object({ kind: z.literal("set_owner"), mutation: ownerMutation }),
]);
export type WorkspaceOp = z.infer<typeof workspaceOp>;
export type WorkspaceOpKind = WorkspaceOp["kind"];

export const workspaceOps = z.array(workspaceOp).min(1).max(WORKSPACE_OPS_MAX);

const copilotOwnerMutation = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("claim"),
		personId: personIdSchema,
	}),
	z.object({
		action: z.literal("transfer"),
		personId: personIdSchema,
		toUserId: personIdSchema,
	}),
	z.object({
		action: z.literal("release"),
		personId: personIdSchema,
	}),
	z.object({
		action: z.literal("assign"),
		people: z.array(personIdSchema).min(1).max(PEOPLE_BATCH_MAX),
		toUserId: personIdSchema.nullable(),
	}),
]);

/** 站内助手提议专用的操作契约：结构上不含保护期确认值，防止模型替用户确认接管。 */
export const copilotOp = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("record_touch"),
		personId: personIdSchema,
		touch: touchSchema,
		takeover: z.literal("direct").optional(),
	}),
	...sharedOps,
	z.object({ kind: z.literal("set_owner"), mutation: copilotOwnerMutation }),
]);

export const WORKSPACE_OP_LABEL: Record<WorkspaceOpKind, string> = {
	record_touch: "登记联系",
	revise_touch: "修改联系记录",
	create_list: "新建清单",
	list_update: "修改清单信息",
	list_upsert_member: "更新清单成员",
	list_add_people: "加入清单",
	list_remove_member: "移出清单",
	list_set_status: "归档或恢复清单",
	set_owner: "调整跟进人",
};

export type PreviewStatus = "ready" | "needs_confirm" | "blocked";

export type PreviewDiffEntry = {
	field: string;
	before: string | null;
	after: string | null;
};

export type OperationPreviewItem = {
	index: number;
	kind: WorkspaceOpKind;
	status: PreviewStatus;
	target: string;
	diff: PreviewDiffEntry[];
	warning?: string;
	reason?: string;
};

export type CommitStatus = "applied" | "skipped" | "failed";

export type CommitReceipt = {
	index: number;
	kind: WorkspaceOpKind;
	status: CommitStatus;
	message: string;
	listId?: string;
};

export type CommitResult = {
	applied: number;
	skipped: number;
	failed: number;
	receipts: CommitReceipt[];
};

/** 站内整理助手读到的当前页面：只带页面已展示给用户的 id 与名称，用来消解「这个人」「这份清单」。 */
export const COPILOT_PAGES = [
	"search",
	"list",
	"candidates",
	"follow-ups",
	"person",
	"other",
] as const;
export const COPILOT_SELECTED_MAX = PEOPLE_BATCH_MAX;
export const COPILOT_MESSAGES_MAX = 12;
export const COPILOT_MESSAGE_CHARS = 16000;
export const COPILOT_AMBIGUOUS_MAX = 10;

const pickedPerson = z.object({
	personId: personIdSchema,
	name: z.string().max(100),
});

export const copilotPageContext = z.object({
	page: z.enum(COPILOT_PAGES),
	listId: listIdSchema.optional(),
	listName: z.string().max(200).optional(),
	personId: personIdSchema.optional(),
	personName: z.string().max(100).optional(),
	selectedPeople: z.array(pickedPerson).max(COPILOT_SELECTED_MAX).optional(),
	view: z.string().max(40).optional(),
});
export type CopilotPageContext = z.infer<typeof copilotPageContext>;

const ambiguousCandidate = z.object({
	personId: personIdSchema,
	name: z.string().max(100),
	role: z.string().max(200),
});

/** 重名待选项的操作草稿：除了人以外都已确定，用户选中候选人后补上 personId 即成一项操作。 */
const ambiguousDraft = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("record_touch"),
		touch: touchSchema,
		takeover: z.literal("direct").optional(),
	}),
	listUpsertMemberOp.omit({ personId: true }),
	listRemoveMemberOp.omit({ personId: true }),
	z.object({
		kind: z.literal("set_owner"),
		mutation: z.discriminatedUnion("action", [
			z.object({ action: z.literal("claim") }),
			z.object({ action: z.literal("release") }),
			z.object({ action: z.literal("transfer"), toUserId: personIdSchema }),
		]),
	}),
]);

export const copilotAmbiguous = z.object({
	reason: z.string().trim().min(1).max(200),
	candidates: z.array(ambiguousCandidate).min(2).max(COPILOT_AMBIGUOUS_MAX),
	draft: ambiguousDraft,
});
export type CopilotAmbiguous = z.infer<typeof copilotAmbiguous>;

export const copilotMessage = z.object({
	role: z.enum(["user", "assistant"]),
	text: z.string().trim().min(1).max(COPILOT_MESSAGE_CHARS),
	/** 携带本轮整理出的操作及是否已执行，供多轮追问增量增删改。 */
	proposal: z
		.object({
			operations: z.array(workspaceOp).max(WORKSPACE_OPS_MAX),
			ambiguous: z
				.array(copilotAmbiguous)
				.max(COPILOT_AMBIGUOUS_MAX)
				.optional(),
			committed: z
				.object({
					applied: z.int().nonnegative(),
					skipped: z.int().nonnegative(),
					failed: z.int().nonnegative(),
				})
				.optional(),
		})
		.optional(),
});
export type CopilotMessage = z.infer<typeof copilotMessage>;

export const copilotTurnInput = z.object({
	messages: z
		.array(copilotMessage)
		.min(1)
		.max(COPILOT_MESSAGES_MAX)
		.refine((m) => m.at(-1)?.role === "user", "最后一条应是你的话"),
	context: copilotPageContext,
	today: z.iso.date(),
});
export type CopilotTurnInput = z.infer<typeof copilotTurnInput>;

export function resolveAmbiguous(
	item: CopilotAmbiguous,
	personId: string,
): WorkspaceOp {
	if (!item.candidates.some((c) => c.personId === personId))
		throw new Error("请从候选人中选择");
	const { draft } = item;
	switch (draft.kind) {
		case "record_touch":
		case "list_upsert_member":
		case "list_remove_member":
			return { ...draft, personId };
		case "set_owner":
			return {
				kind: "set_owner",
				mutation: { ...draft.mutation, personId },
			};
	}
}

export type CopilotProposal = {
	operations: WorkspaceOp[];
	previews: OperationPreviewItem[];
	ambiguous: CopilotAmbiguous[];
};

export type CopilotTurnResult = {
	reply: string;
	proposal: CopilotProposal | null;
};
