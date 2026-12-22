import { z } from "zod";
import { ownerMutation, touchTakeover } from "./candidates";
import { DomainError } from "./errors";
import { PEOPLE_BATCH_MAX } from "./paging";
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
} from "./sourcing-list";
import { touchSchema } from "./touch";

/**
 * 写操作的同构契约：界面、站内 AI 助手与外部 MCP 都按这里的结构表达同一组命令。
 * 批量预检与执行只接受常规修改；删除清单、删除联系记录与删除外部资料只能在界面上逐条确认，
 * 刻意不进批量联合类型，不能经由助手或外部令牌表达。
 */
export const WORKSPACE_OPS_MAX = 50;

const listRootSchema = personIdSchema.nullable();

export const recordTouchOp = z.object({
	kind: z.literal("record_touch"),
	personId: personIdSchema,
	touch: touchSchema,
	takeover: touchTakeover.optional(),
});
/** 站内助手提议专用：结构上不含保护期确认值，防止模型替用户确认接管。 */
export const copilotRecordTouchOp = recordTouchOp.extend({
	takeover: z.literal("direct").optional(),
});

export const reviseTouchOp = z.object({
	kind: z.literal("revise_touch"),
	touchId: z.int().positive(),
	touch: touchSchema,
});

export const createListOp = z.object({
	kind: z.literal("create_list"),
	name: listNameSchema,
	brief: listBriefSchema.default(""),
	visibility: listVisibilitySchema.optional(),
	orgPath: listOrgPathSchema.optional(),
	members: z.array(memberEntry).max(PEOPLE_BATCH_MAX).optional(),
});
/** 关联搜索只在界面上由创建人挑选，不向助手与外部令牌开放。 */
export const uiCreateListOp = createListOp.extend({
	root: listRootSchema.optional(),
});

export const listUpdateOp = z.object({
	kind: z.literal("list_update"),
	listId: listIdSchema,
	name: listNameSchema.optional(),
	brief: listBriefSchema.optional(),
	visibility: listVisibilitySchema.optional(),
	orgPath: listOrgPathSchema.optional(),
});
export const uiListUpdateOp = listUpdateOp.extend({
	root: listRootSchema.optional(),
});

export const listUpsertMemberOp = z.object({
	kind: z.literal("list_upsert_member"),
	listId: listIdSchema,
	personId: personIdSchema,
	stage: memberStageSchema.optional(),
	note: memberNoteSchema.optional(),
});

export const listAddPeopleOp = z.object({
	kind: z.literal("list_add_people"),
	listId: listIdSchema,
	people: z.array(personIdSchema).min(1).max(PEOPLE_BATCH_MAX),
});

export const listRemoveMemberOp = z.object({
	kind: z.literal("list_remove_member"),
	listId: listIdSchema,
	personId: personIdSchema,
});

export const listSetStatusOp = z.object({
	kind: z.literal("list_set_status"),
	listId: listIdSchema,
	status: z.enum(LIST_STATUSES),
});

export const setOwnerOp = z.object({
	kind: z.literal("set_owner"),
	mutation: ownerMutation,
});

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
export const copilotSetOwnerOp = setOwnerOp.extend({
	mutation: copilotOwnerMutation,
});

export const deleteListOp = z.object({
	kind: z.literal("delete_list"),
	listId: listIdSchema,
});
export const deleteTouchOp = z.object({
	kind: z.literal("delete_touch"),
	touchId: z.int().positive(),
});
export const deleteSourceOp = z.object({
	kind: z.literal("delete_source"),
	sourceId: z.string().min(1).max(64),
});

/**
 * 寻访清单命令在界面通道上的完整结构：界面逐条提交、领域写服务执行都只认这一种说法，
 * 助手与外部令牌能用的清单命令是它的子集。
 */
export const sourcingCommand = z.discriminatedUnion("kind", [
	uiCreateListOp,
	uiListUpdateOp,
	listSetStatusOp,
	deleteListOp,
	listAddPeopleOp,
	listUpsertMemberOp,
	listRemoveMemberOp,
]);
export type SourcingCommand = z.input<typeof sourcingCommand>;
export type SourcingCommandKind = SourcingCommand["kind"];

/** 界面确认时提交的批量操作：各命令在界面通道上的完整结构。 */
export const workspaceOp = z.discriminatedUnion("kind", [
	recordTouchOp,
	reviseTouchOp,
	uiCreateListOp,
	uiListUpdateOp,
	listUpsertMemberOp,
	listAddPeopleOp,
	listRemoveMemberOp,
	listSetStatusOp,
	setOwnerOp,
]);
export type WorkspaceOp = z.infer<typeof workspaceOp>;
export type WorkspaceOpKind = WorkspaceOp["kind"];

export const workspaceOps = z.array(workspaceOp).min(1).max(WORKSPACE_OPS_MAX);

export const guardedOp = z.discriminatedUnion("kind", [
	deleteListOp,
	deleteTouchOp,
	deleteSourceOp,
]);
export type GuardedOp = z.infer<typeof guardedOp>;

export type CommandOp = WorkspaceOp | GuardedOp;
export type CommandKind = CommandOp["kind"];
export type OpOf<K extends CommandKind> = Extract<CommandOp, { kind: K }>;

export const COMMAND_LABEL: Record<CommandKind, string> = {
	record_touch: "登记联系",
	revise_touch: "修改联系记录",
	create_list: "新建清单",
	list_update: "修改清单信息",
	list_upsert_member: "更新清单成员",
	list_add_people: "加入清单",
	list_remove_member: "移出清单",
	list_set_status: "归档或恢复清单",
	set_owner: "调整跟进人",
	delete_list: "删除清单",
	delete_touch: "删除联系记录",
	delete_source: "删除外部资料",
};

const operationKind = z.enum(
	workspaceOp.options.map((op) => op.shape.kind.value),
);
const previewDiffEntry = z.object({
	field: z.string(),
	before: z.string().nullable(),
	after: z.string().nullable(),
});
const operationPreview = z.object({
	index: z.int().nonnegative(),
	kind: operationKind,
	status: z.enum(["ready", "needs_confirm", "blocked"]),
	target: z.string(),
	diff: z.array(previewDiffEntry),
	warning: z.string().optional(),
	reason: z.string().optional(),
});
export type PreviewDiffEntry = z.infer<typeof previewDiffEntry>;
export type OperationPreviewItem = z.infer<typeof operationPreview>;
export type PreviewStatus = OperationPreviewItem["status"];

const commitReceipt = z.object({
	index: z.int().nonnegative(),
	kind: operationKind,
	status: z.enum(["applied", "skipped", "failed"]),
	message: z.string(),
	listId: z.string().optional(),
});
const commitCounts = z.object({
	applied: z.int().nonnegative(),
	skipped: z.int().nonnegative(),
	failed: z.int().nonnegative(),
});
export type CommitReceipt = z.infer<typeof commitReceipt>;
export type CommitStatus = CommitReceipt["status"];
export type CommitResult = z.infer<typeof commitCounts> & {
	receipts: CommitReceipt[];
};

/** 站内 AI 助手读到的当前页面：只带页面已展示给用户的 id 与名称，用来消解「这个人」「这份清单」。 */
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
export const SEARCH_TITLE_MAX = 200;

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
	turnId: z.string().min(1).max(64).optional(),
	searchTitle: z.string().max(SEARCH_TITLE_MAX).optional(),
});
export type CopilotPageContext = z.infer<typeof copilotPageContext>;

const ambiguousCandidate = z.object({
	personId: personIdSchema,
	name: z.string().max(100),
	role: z.string().max(200),
});

/** 重名待选项的操作草稿：除了人以外都已确定，用户选中候选人后补上 personId 即成一项操作。 */
export const AMBIGUOUS_DRAFT = {
	record_touch: copilotRecordTouchOp.omit({ personId: true }),
	list_upsert_member: listUpsertMemberOp.omit({ personId: true }),
	list_remove_member: listRemoveMemberOp.omit({ personId: true }),
	set_owner: z.object({
		kind: z.literal("set_owner"),
		mutation: z.discriminatedUnion("action", [
			z.object({ action: z.literal("claim") }),
			z.object({ action: z.literal("release") }),
			z.object({ action: z.literal("transfer"), toUserId: personIdSchema }),
		]),
	}),
} as const;
export type AmbiguousKind = keyof typeof AMBIGUOUS_DRAFT;
type AmbiguousDraft = z.infer<(typeof AMBIGUOUS_DRAFT)[AmbiguousKind]>;

/** 按给定草稿构造重名待选项结构；AI 助手按账号可用的命令裁剪草稿种类。 */
export function ambiguousSchema<D extends z.ZodObject>(drafts: readonly D[]) {
	const [first, ...rest] = drafts;
	if (!first) throw new Error("重名待选项至少需要一种操作草稿");
	return z.object({
		reason: z.string().trim().min(1).max(200),
		candidates: z.array(ambiguousCandidate).min(2).max(COPILOT_AMBIGUOUS_MAX),
		draft: z.discriminatedUnion("kind", [first, ...rest]),
	});
}

export const copilotAmbiguous = ambiguousSchema(Object.values(AMBIGUOUS_DRAFT));
export type CopilotAmbiguous = z.infer<typeof copilotAmbiguous>;

export const copilotSearch = z.object({
	status: z.enum(["running", "ready", "failed"]).optional(),
	turnId: z.string().trim().min(1).max(64),
	title: z.string().max(SEARCH_TITLE_MAX),
});
/** 这一轮里替用户发起的搜索，界面给出打开结果的入口。 */
export type CopilotSearch = z.infer<typeof copilotSearch>;

export function upsertSearch(searches: CopilotSearch[], search: CopilotSearch) {
	const index = searches.findIndex((item) => item.turnId === search.turnId);
	if (index < 0) searches.push(search);
	else searches[index] = search;
	return index < 0;
}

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
			committed: commitCounts.optional(),
		})
		.optional(),
	/** 携带本轮发起的搜索，供多轮追问沿原链补充条件或直接读取结果。 */
	searches: z.array(copilotSearch).max(COPILOT_AMBIGUOUS_MAX).optional(),
});
export type CopilotMessage = z.infer<typeof copilotMessage>;

export const copilotSessionId = z.string().trim().min(1).max(64);
export const copilotTurnInput = z.object({
	sessionId: copilotSessionId.optional(),
	searchRootId: copilotSearch.shape.turnId.optional(),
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
		throw new DomainError("请从候选人中选择");
	const draft: AmbiguousDraft = item.draft;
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

const copilotProposal = z.object({
	operations: z.array(workspaceOp),
	previews: z.array(operationPreview),
	ambiguous: z.array(copilotAmbiguous),
});
export type CopilotProposal = z.infer<typeof copilotProposal>;
export const copilotStoredProposal = copilotProposal.extend({
	committedOps: workspaceOps.optional(),
	committed: commitCounts.optional(),
	receipts: z.array(commitReceipt).optional(),
});
export type CopilotStoredProposal = z.infer<typeof copilotStoredProposal>;

const copilotActivity = z.object({
	id: z.string(),
	label: z.string(),
	detail: z.string().optional(),
	state: z.enum(["running", "done", "failed"]),
});
export type CopilotActivity = z.infer<typeof copilotActivity>;
export const copilotStoredMessage = z.object({
	id: z.int().positive(),
	sessionId: copilotSessionId,
	role: copilotMessage.shape.role,
	status: z.enum(["running", "done", "stopped", "failed"]).default("done"),
	text: z.string(),
	activities: z.array(copilotActivity).nullable(),
	proposal: copilotStoredProposal.nullable(),
	searches: z.array(copilotSearch).nullable(),
	createdAt: z.iso.datetime(),
});
export type CopilotStoredMessage = z.infer<typeof copilotStoredMessage>;
export const copilotSessionSummary = z.object({
	id: copilotSessionId,
	title: z.string().max(200),
	searchRootId: copilotSearch.shape.turnId.nullable(),
	latestTurnId: copilotSearch.shape.turnId.nullable(),
	searchRootIds: z.array(copilotSearch.shape.turnId),
	running: z.boolean(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
});
export type CopilotSessionSummary = z.infer<typeof copilotSessionSummary>;
export const copilotSessionDetail = copilotSessionSummary.extend({
	messages: z.array(copilotStoredMessage),
});
export type CopilotSessionDetail = z.infer<typeof copilotSessionDetail>;

export type CopilotTurnResult = {
	reply: string;
	proposal: CopilotProposal | null;
	searches: CopilotSearch[];
};

/** AI 助手边做边推给页面的事件；正文以最后一段为准，text-reset 表示前面的过渡说法作废。 */
export type CopilotStreamEvent =
	| { type: "activity"; activity: CopilotActivity }
	| { type: "text"; text: string }
	| { type: "text-reset" }
	| { type: "session"; session: CopilotSessionSummary }
	| { type: "search"; search: CopilotSearch }
	| {
			type: "result";
			result: CopilotTurnResult;
			messageId?: number;
			activities?: CopilotActivity[];
	  }
	| { type: "error"; message: string; messageId?: number };
