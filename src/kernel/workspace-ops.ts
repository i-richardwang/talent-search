import { z } from "zod";
import { ownerMutation, touchTakeover } from "./candidates";
import { PEOPLE_BATCH_MAX } from "./paging";
import { isTerminalEvent, type RunEvent } from "./run";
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
import {
	copilotTouchChange,
	TOUCH_INTENTS,
	touchChangeSchema,
	touchSchema,
} from "./touch";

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
export const reviseTouchOp = z.object({
	kind: z.literal("revise_touch"),
	touchId: z.int().positive(),
	touch: touchChangeSchema,
});
export const copilotReviseTouchOp = reviseTouchOp.extend({
	touch: copilotTouchChange,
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

/** 一批操作的预检；digest 是这批操作与逐项结果的指纹，执行时带回来表示用户确认的就是这一份。 */
export type OperationPlan = { items: OperationPreviewItem[]; digest: string };
export const planDigest = z.string().regex(/^[0-9a-f]{64}$/);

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

/**
 * 执行一批操作的结果。没有留下任何改动的两种情况都带回当前的预检，由用户看过再交一次：
 * drifted 是数据与带来的 digest 对不上了，needs_confirm 是有要先确认的项却没有带 digest。
 */
export type CommitOutcome =
	| { status: "committed"; result: CommitResult }
	| { status: "drifted" | "needs_confirm"; plan: OperationPlan };

/** 页面上单条提交的结果：需要先确认时什么都没有写，用户确认后带着 digest 再交一次。 */
export type Submitted<R> =
	| { needsConfirm: false; result: R }
	| { needsConfirm: true; reason: string; digest: string };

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
export const COPILOT_SEARCHES_MAX = 10;
export const COPILOT_CANDIDATES_MAX = 15;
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
	record_touch: recordTouchOp.omit({ personId: true }),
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
export type AmbiguousDraft = z.infer<(typeof AMBIGUOUS_DRAFT)[AmbiguousKind]>;

/** 按给定草稿构造重名待选项结构；AI 助手按账号可用的命令裁剪草稿种类。 */
export function ambiguousSchema<D extends z.ZodObject>(drafts: readonly D[]) {
	const [first, ...rest] = drafts;
	if (!first) throw new Error("重名待选项至少需要一种操作草稿");
	return z.object({
		groupKey: z.string().trim().min(1).max(64).optional(),
		reason: z.string().trim().min(1).max(200),
		candidates: z.array(ambiguousCandidate).max(COPILOT_CANDIDATES_MAX),
		truncated: z.boolean().optional(),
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

/** 服务端已解析的人名，按所在正文的 UTF-16 下标记录左闭右开区间。 */
const copilotRef = z.object({
	start: z.int().nonnegative(),
	end: z.int().positive(),
	personId: personIdSchema,
});
export type CopilotRef = z.infer<typeof copilotRef>;

export const proposalKey = z.string().regex(/^(?:(?:op|pick)-\d{1,2}|r\d+)$/);
const proposalKeys = z.array(proposalKey).max(WORKSPACE_OPS_MAX);
export type CopilotResume = {
	messageId: number;
	revision: number;
	keys: string[];
};

export const copilotDraftChange = z.union([
	z.strictObject({ key: proposalKey, op: workspaceOp }),
	z.strictObject({ key: proposalKey, personId: personIdSchema }),
	z.strictObject({ key: proposalKey, remove: z.literal(true) }),
]);
export type CopilotDraftChange = z.infer<typeof copilotDraftChange>;

export const draftTouchFields = {
	touched: z.iso.date().optional(),
	nextFollowUp: z.iso.date().optional(),
	intent: z.enum(TOUCH_INTENTS).optional(),
	appendNotes: z.string().trim().min(1).max(2000).optional(),
};
export const draftMemberFields = {
	stage: memberStageSchema.optional(),
	note: memberNoteSchema.min(1).optional(),
};
export const draftClearField = z.enum(["touched", "intent", "nextFollowUp"]);
export type DraftUpdate = {
	key: string;
	personId?: string;
	set?: z.infer<
		z.ZodObject<typeof draftTouchFields & typeof draftMemberFields>
	>;
	clear?: z.infer<typeof draftClearField>[];
};

export const copilotMessage = z.object({
	role: z.enum(["user", "assistant"]),
	text: z.string().trim().min(1).max(COPILOT_MESSAGE_CHARS),
	refs: z.array(copilotRef).optional(),
	/** 携带本轮整理出的操作及是否已执行，供多轮追问增量增删改。 */
	proposal: z
		.object({
			messageId: z.int().positive().optional(),
			revision: z.int().nonnegative().optional(),
			keys: proposalKeys.optional(),
			operations: z.array(workspaceOp).max(WORKSPACE_OPS_MAX),
			ambiguous: z.array(copilotAmbiguous).max(WORKSPACE_OPS_MAX).optional(),
			completed: z.array(workspaceOp).max(WORKSPACE_OPS_MAX).optional(),
			committed: commitCounts.optional(),
		})
		.optional(),
	/** 携带本轮发起的搜索，供多轮追问沿原链补充条件或直接读取结果。 */
	searches: z.array(copilotSearch).max(COPILOT_SEARCHES_MAX).optional(),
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

export function bindPerson(
	draft: AmbiguousDraft,
	personId: string,
): WorkspaceOp {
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

const proposalSource = z.object({
	messageId: z.int().nonnegative(),
	start: z.int().nonnegative(),
	end: z.int().positive(),
});
export type CopilotProposalSource = z.infer<typeof proposalSource>;

const copilotProposal = z.object({
	nextRow: z.int().positive().optional(),
	revision: z.int().nonnegative().optional(),
	originId: z.int().positive().optional(),
	keys: proposalKeys.optional(),
	sources: z.record(proposalKey, proposalSource).optional(),
	privateOmitted: z.literal(true).optional(),
	operations: z.array(workspaceOp),
	previews: z.array(operationPreview),
	/** 整批操作的预检指纹；没有可执行的操作时为 null。 */
	digest: planDigest.nullable(),
	ambiguous: z.array(copilotAmbiguous),
});
export type CopilotProposal = z.infer<typeof copilotProposal>;
export const copilotBatch = z.object({
	id: z.uuid(),
	keys: proposalKeys.min(1),
});
export type CopilotBatch = z.infer<typeof copilotBatch>;
export const copilotStoredProposal = copilotProposal.extend({
	ambiguous: z.array(
		copilotAmbiguous.extend({
			selectedPersonId: personIdSchema.optional(),
			boundBy: proposalKey.optional(),
			preview: operationPreview.optional(),
		}),
	),
	completed: z
		.array(
			z.object({ key: proposalKey, op: workspaceOp, receipt: commitReceipt }),
		)
		.optional(),
	committedOps: workspaceOps.optional(),
	committed: commitCounts.optional(),
	receipts: z.array(commitReceipt).optional(),
});
export type CopilotStoredProposal = z.infer<typeof copilotStoredProposal>;

export function proposalPerson(op: WorkspaceOp) {
	if ("personId" in op) return op.personId;
	if (op.kind === "set_owner" && "personId" in op.mutation)
		return op.mutation.personId;
}

/** 旧提议的整条纪要无法区分用户要清空和模型漏填。 */
export function obsoleteRevision(op: WorkspaceOp) {
	return op.kind === "revise_touch" && op.touch.notes !== undefined;
}

/** 存储按是否需要选人分组，展示与对话始终沿用用户最初的行序。 */
export function inDraftOrder<T extends { key: string | undefined }>(rows: T[]) {
	const order = (key?: string) =>
		key?.startsWith("r") ? Number(key.slice(1)) : 0;
	return rows.sort((a, b) => order(a.key) - order(b.key));
}

/** 同一处提及可以派生多项操作；其中一项确认后，其余项只能沿用这个人。 */
export function proposalRows(proposal: CopilotStoredProposal) {
	const pickKey = (i: number) =>
		proposal.keys?.[proposal.operations.length + i] ?? `pick-${i}`;
	const completed = new Map(proposal.completed?.map((it) => [it.key, it]));
	const bound = new Map<string, string>();
	for (const [i, item] of proposal.ambiguous.entries()) {
		const done = completed.get(pickKey(i));
		const id = done ? proposalPerson(done.op) : item.selectedPersonId;
		if (item.groupKey && id) bound.set(item.groupKey, id);
	}
	return inDraftOrder([
		...proposal.operations.map((op, i) => {
			const key = proposal.keys?.[i] ?? `op-${i}`;
			return {
				key,
				op,
				item: undefined,
				preview: proposal.previews[i],
				done: completed.get(key),
			};
		}),
		...proposal.ambiguous.map((item, i) => {
			const key = pickKey(i);
			const id =
				item.selectedPersonId ?? (item.groupKey && bound.get(item.groupKey));
			const done = completed.get(key);
			const op = done?.op ?? (id ? bindPerson(item.draft, id) : undefined);
			return { key, op, item, preview: item.preview, done };
		}),
	]);
}

function remainingRows(proposal: CopilotStoredProposal) {
	const rows =
		proposal.committed || proposal.committedOps
			? []
			: proposalRows(proposal).filter(
					(row) => !row.done && !(row.op && obsoleteRevision(row.op)),
				);
	return {
		operations: rows.filter((row) => row.op),
		ambiguous: rows.filter((row) => !row.op),
	};
}

export function remainingProposalKeys(proposal: CopilotStoredProposal) {
	const { operations, ambiguous } = remainingRows(proposal);
	return [...operations, ...ambiguous].map((row) => row.key);
}

export function remainingProposal(proposal: CopilotStoredProposal) {
	const { operations, ambiguous } = remainingRows(proposal);
	return {
		operations: operations.flatMap((row) => row.op ?? []),
		ambiguous: ambiguous.flatMap((row) => row.item ?? []),
	};
}

const copilotActivity = z.object({
	id: z.string(),
	label: z.string(),
	detail: z.string().optional(),
	state: z.enum(["running", "done", "failed"]),
});
export type CopilotActivity = z.infer<typeof copilotActivity>;
const copilotStoredMessage = z.object({
	/** 还没落库、只在页面上呈现的消息编号为负。 */
	id: z.int(),
	sessionId: copilotSessionId,
	role: copilotMessage.shape.role,
	status: z.enum(["done", "stopped", "failed"]).default("done"),
	text: z.string(),
	refs: z.array(copilotRef).optional(),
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
	running: z.boolean(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
});
export type CopilotSessionSummary = z.infer<typeof copilotSessionSummary>;
export const copilotSessionDetail = copilotSessionSummary.extend({
	/** 正在进行的回复：它还不是消息，内容要订阅这次运行的事件得到。 */
	activeRun: z
		.object({ id: z.string(), startedAt: z.iso.datetime() })
		.nullable(),
	messages: z.array(copilotStoredMessage),
});
export type CopilotSessionDetail = z.infer<typeof copilotSessionDetail>;

/**
 * AI 助手边做边推给页面的事件；正文以最后一段为准，text-reset 表示前面的过渡说法作废。
 * 结束事件只有两种：settled 带着已落库的定稿，interrupted 表示进程没了、没人收尾。
 */
export type CopilotStreamEvent =
	| { type: "activity"; activity: CopilotActivity }
	| { type: "text"; text: string; refs?: CopilotRef[] }
	| { type: "text-reset" }
	| { type: "session"; session: CopilotSessionSummary; userMessageId?: number }
	| { type: "search"; search: CopilotSearch }
	| {
			type: "settled";
			replacedMessageId?: number;
			message: CopilotStoredMessage;
	  }
	| { type: "interrupted" };

export const COPILOT_INTERRUPTED = "连接已重置，这一轮未能完成，请重试";

type SettledStatus = CopilotStoredMessage["status"];
export type CopilotReply = {
	status: "running" | SettledStatus;
	text: string;
	refs?: CopilotRef[];
	activities: CopilotActivity[];
	searches: CopilotSearch[];
	proposal: CopilotStoredProposal | null;
};
export type SettledReply = CopilotReply & { status: SettledStatus };

const NO_REPLY: CopilotReply = {
	status: "running",
	text: "",
	activities: [],
	searches: [],
	proposal: null,
};

function upsert<T>(items: T[], item: T, same: (other: T) => boolean): T[] {
	const index = items.findIndex(same);
	return index < 0
		? [...items, item]
		: items.with(index, { ...items[index], ...item });
}

/** 回复到此为止：还在进行的步骤与搜索不会再有结果，一并记成没完成。 */
export function settleReply(
	{ refs: _, ...reply }: CopilotReply,
	end: Pick<SettledReply, "status" | "text" | "refs"> &
		Partial<Pick<SettledReply, "proposal">>,
): SettledReply {
	return {
		...reply,
		activities: reply.activities.map((a) =>
			a.state === "running" ? { ...a, state: "failed" } : a,
		),
		searches: reply.searches.map((s) =>
			s.status === "running" ? { ...s, status: "failed" } : s,
		),
		...end,
	};
}

/** 没说完就停下的回复：已经出来的正文留着，后面写明为什么停下。 */
export function cutReply(
	reply: CopilotReply,
	status: "stopped" | "failed",
	why: string,
): SettledReply {
	const text = [reply.text.trim(), why].filter(Boolean).join("\n");
	const offset = reply.text.length - reply.text.trimStart().length;
	return settleReply(reply, {
		status,
		text,
		...(reply.refs && { refs: shiftRefs(reply.refs, -offset) }),
	});
}

/** 进程没了、没人收尾的回复；已经定稿的不变。 */
export function interruptReply(reply: CopilotReply): SettledReply {
	const { status } = reply;
	return status === "running"
		? cutReply(reply, "failed", COPILOT_INTERRUPTED)
		: { ...reply, status };
}

function shiftRefs(refs: CopilotRef[], offset: number): CopilotRef[] {
	return refs.map(({ start, end, personId }) => ({
		start: start + offset,
		end: end + offset,
		personId,
	}));
}

type ReplyText = Pick<CopilotReply, "text" | "refs">;

export function appendCopilotText<T extends ReplyText>(
	reply: T,
	chunk: ReplyText,
): T {
	const next = { ...reply, text: reply.text + chunk.text };
	if (chunk.refs?.length)
		next.refs = [
			...(reply.refs ?? []),
			...shiftRefs(chunk.refs, reply.text.length),
		];
	return next;
}

function foldCopilotEvent(
	reply: CopilotReply,
	event: CopilotStreamEvent,
): CopilotReply {
	switch (event.type) {
		case "text":
			return appendCopilotText(reply, event);
		case "text-reset": {
			const { refs: _, ...rest } = reply;
			return { ...rest, text: "" };
		}
		case "activity": {
			const { activity } = event;
			return {
				...reply,
				activities: upsert(
					reply.activities,
					activity,
					(a) => a.id === activity.id,
				),
			};
		}
		case "search": {
			const { search } = event;
			return {
				...reply,
				searches: upsert(
					reply.searches,
					search,
					(s) => s.turnId === search.turnId,
				),
			};
		}
		case "settled": {
			const { status, text, refs, activities, searches, proposal } =
				event.message;
			return {
				status,
				text,
				...(refs && { refs }),
				activities: activities ?? [],
				searches: searches ?? [],
				proposal,
			};
		}
		case "interrupted":
			return interruptReply(reply);
		default:
			return reply;
	}
}

/** 由事件得出回复的内容：服务端定稿、进程没了以后补记、页面实时显示都用它，三处才不会各说各话。 */
export function foldCopilotEvents(
	events: Iterable<CopilotStreamEvent>,
	from: CopilotReply = NO_REPLY,
): CopilotReply {
	let reply = from;
	for (const event of events) reply = foldCopilotEvent(reply, event);
	return reply;
}

/** 运行事件换成助手的事件；没有内容的结束事件是租约过期后补记的，按中断说。 */
export function copilotEventOf(event: RunEvent): CopilotStreamEvent | null {
	const payload = event.payload as Partial<CopilotStreamEvent> | null;
	if (payload && typeof payload === "object" && "type" in payload)
		return payload as CopilotStreamEvent;
	return isTerminalEvent(event.type) ? { type: "interrupted" } : null;
}
