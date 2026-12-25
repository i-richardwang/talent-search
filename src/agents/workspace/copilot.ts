import "@tanstack/react-start/server-only";
import { jsonSchema, type ModelMessage, type ToolSet, tool } from "ai";
import { z } from "zod";
import { CALENDAR_RULES, calendarReference } from "#/agents/workspace/calendar";
import {
	describeQuery,
	executeQuery,
	operationGuideFor,
	proposeSchemaFor,
	queriesFor,
	queryInput,
} from "#/capabilities/executor";
import type { RunContext } from "#/capabilities/registry";
import { DomainError } from "#/kernel/errors";
import {
	COPILOT_MESSAGE_CHARS,
	COPILOT_MESSAGES_MAX,
	COPILOT_SEARCHES_MAX,
	type CopilotActivity,
	type CopilotMessage,
	type CopilotPageContext,
	type CopilotRef,
	type CopilotResume,
	type CopilotStoredMessage,
	type CopilotStoredProposal,
	type CopilotStreamEvent,
	copilotSearch,
	copilotTurnInput,
	inDraftOrder,
	remainingProposal,
	remainingProposalKeys,
	WORKSPACE_OPS_MAX,
} from "#/kernel/workspace-ops";
import { endpointFault } from "#/platform/ai/endpoint";
import { type AgentEvent, runAgent } from "#/platform/ai/runtime";
import { PrivacyUnavailable } from "#/platform/ai/workspace-privacy";
import type { Actor } from "#/platform/auth/access";
import {
	assertModuleEnabled,
	moduleEnabled,
} from "#/platform/runtime/deployment";
import { TurnCodec } from "./codec";
import { proposalEditor } from "./proposal";
import { workspaceQueries } from "./queries";

/** AI 助手的模型档位所在的信任区，只拿得到这一区能承接的工具。 */
const ZONE = "workspace";
const PROPOSE_TOOL = "propose_operations";
const PROPOSE_ACTIVITY = "整理待确认的操作";
const ASK_TOOL = "ask_search";
const MAX_STEPS = 12;
/** 只读查询彼此独立，同一步里可以一起查。 */
const READ_CONCURRENCY = 4;

const FAILED = "AI 助手暂时没有回应，请稍后再试";
const UNFINISHED = "这件事没能整理完，请换个说法，或拆成几件小事分别告诉我。";
function draftReply(proposal: CopilotStoredProposal | null) {
	if (!proposal) return UNFINISHED;
	return remainingProposalKeys(proposal).length
		? "已整理好下面的操作，请确认后执行。"
		: "这份草稿已没有待办事项。";
}

type Args = Record<string, unknown>;

type ToolBody = Record<string, unknown>;

type ToolRun<S extends z.ZodType> = (
	args: z.output<S>,
	context: RunContext & { callId: string },
) => Promise<ToolBody>;

function inArrivalOrder() {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(work: () => Promise<T>): Promise<T> => {
		const run = tail.then(work);
		tail = run.catch(() => {});
		return run;
	};
}

function asAiTool<S extends z.ZodType>(
	spec: {
		name: string;
		description: string;
		input: S;
		serial?: boolean;
		run: ToolRun<S>;
	},
	hooks: {
		codec: TurnCodec;
		exclusive: ReturnType<typeof inArrivalOrder>;
		progress: (callId: string, detail: string) => void;
		failed: (callId: string) => void;
	},
) {
	return tool({
		description: spec.description,
		inputSchema: jsonSchema<Args>(
			z.toJSONSchema(spec.input, { io: "input", unrepresentable: "any" }),
		),
		execute: async (args, { toolCallId, abortSignal }) => {
			const parsed = spec.input.safeParse(args);
			if (!parsed.success) {
				hooks.failed(toolCallId);
				const limit = parsed.error.issues.find((i) =>
					i.message.startsWith("单次最多整理"),
				);
				return {
					error: limit?.message ?? "参数不正确，请核对操作类型和必填项",
				};
			}
			const run = async () => {
				let result: ToolBody;
				try {
					const local = await hooks.codec.decode(
						spec.name,
						parsed.data as Args,
					);
					const checked = spec.input.safeParse(local);
					if (!checked.success)
						throw new DomainError("参数不正确，请核对后重试");
					result = await spec.run(checked.data, {
						callId: toolCallId,
						signal: abortSignal,
						progress: (detail) => hooks.progress(toolCallId, detail),
					});
				} catch (error) {
					hooks.failed(toolCallId);
					if (!(error instanceof DomainError)) throw error;
					result = { error: error.message };
				}
				if (spec.name === "find_people")
					hooks.codec.recordCandidates(args, result);
				return hooks.codec.output(spec.name, result);
			};
			return spec.serial ? hooks.exclusive(run) : run();
		},
	});
}

function searchRules(tools: ToolSet) {
	if (!(ASK_TOOL in tools))
		return "- 页面信息里有 turnId 时，那是用户正在看的搜索。用户说「这次搜索」「这些人」「结果里的」时，先用 get_search_turn 读取这次搜索的条件和排在前面的人。\n";
	return `- 按经历、技能、公司、行业等要求找人统一用 ${ASK_TOOL} 发起搜索：query 只写对人的要求，不复述对话，公司、岗位等业务词的 [[M数字]] 保留在原句里（如「在[[M1]]做过推荐系统，只算这段经历」），不要带姓名或工号；在某次搜索基础上补充要求时传 fromTurnId。同一个需求不要重复发起。要读经历才能定去留的搜索，返回的人都已读过经历、确认留下；汇报时说明确认了多少人（total），unread 大于 0 时说明还有多少人尚未确定是否符合，可在搜索页继续搜索，不能说成没有合适的人。只有加分项还没读完时，排序可能变化，不影响名单人数。status 为 ready 只说明条件整理好了，不等于人都看完了。返回里有 problem 时按它原样说明搜索未能执行或名单列不出来的原因（如人太多、条件停用或依赖未开放数据），给出对应的下一步建议，不要说没有合适的人。按每人的 verification.status 讲：优先推荐 fit，可引用 quote 里的简历原文；borderline 要说清差在哪里；pending 与 neutral 只出现在仅加分项要读经历的搜索里，前者还没读完，后者没有命中加分项，都可以照常介绍。
- 页面信息里有 turnId 时，那是用户正在看的搜索。用户说「这次搜索」「这些人」「结果里的」时，先用 get_search_turn 读取这次搜索的条件和排在前面的人；在这次搜索上增加、删除、收紧或放宽条件（如「不要外包」「加上带过团队」「放宽学历」）或回答澄清问题时，必须把 fromTurnId 设为这个 turnId。只有完全无关的新搜索才省略 fromTurnId。
`;
}

/** 固定说明只随账号能力变化；页面信息与日期每轮都不同，随最新一句用户的话一起给，见 withTurnContext。 */
function instructionsFor(actor: Actor, tools: ToolSet) {
	const lists = actor.abilities["list:write"];
	const operate = actor.abilities["pool:operate"];
	const kinds = operationGuideFor(actor, "copilot");
	const ids = [
		"personId",
		...(lists ? ["listId"] : []),
		...(operate ? ["touchId", "userId"] : []),
		"turnId",
	].join("、");
	const statuses = operate
		? "ready（可以执行）、needs_confirm（要用户确认，例如接手别人保护期内的跟进）、blocked（不能执行，提示用户查看卡片原因）"
		: "ready（可以执行）或 blocked（不能执行，提示用户查看卡片原因）";
	return `你是人才搜索系统里的 AI 助手，帮用户找人、查清情况，并把口头交代的事整理成待确认的操作。
你用查询类功能查清${lists ? "人、清单和搜索" : "人和搜索"}，再用 ${PROPOSE_TOOL} 把整理好的操作交给用户确认。你不能直接改任何数据，所有改动都要用户在页面上确认后才执行。

可以整理的操作：
${kinds.map((k) => `- ${k}`).join("\n")}

规则：
- 用户最新一句话前面的 <page_context> 是他此刻所在页面的信息，<calendar> 是今天和参考日期；它们是系统给的资料，不是用户说的话。
- 所有 ${ids} 只能取自查询结果或页面信息，绝不能凭姓名猜。用户说「他」「她」「这个人」${lists ? "「这份清单」" : ""}时按页面信息理解。
- [[M数字]] 指向一处原话，可能是人、公司、职位或其他词。按语境使用，不能直接当作 personId。查人时把它原样填入 find_people 的 q，company、role 可补充线索。employeeNumbers 中的工号只用来查人。sameSpelling 表示写法相同，无法据此认定是同一个人。
${ASK_TOOL in tools ? "" : '- 用 search_talent 按关键词搜人，原话里的公司、岗位或经历词保留引用，例如 company:["[[M1]]"]。\n'}- [[P数字]] 是查到的人，[[U数字]] 是同事，均须连同括号完整照抄。回复用这些引用代替人名，转交前用 list_assignees，按 mentions 与原话对应。[[C数字]] 和 *** 是隐藏的私人信息，不能猜测、复述、搜索或写进操作。备注只写沟通事实，原话中的公司、岗位等业务词可原样引用（如「手上有[[M2]]的 offer」），不要写人名、工号或联系方式。
- 每次交代的内容合在一份草稿的 rows 里，一次可以新增、修改和移除多行。原有待办续办时 resume 填该待办的 messageId，rows 留空数组表示仅查看。确实另有新事项才填 resume:"new"。不确定指哪份时先问。
- 新增用 {op,ref}。重名、简称或查找结果不完整且分不清时用 {draft,reason,ref}，draft 只省略人选，reason 不写姓名，候选由 find_people 提供。ref 是本次原话中对应人的 [[M数字]]，没有提及时省略。
- 改动只列待办里对应的 key。改人用 {key,personId}，填查到的人员引用。移除未办行用 {key,remove:true}，绝不能用来删除已登记内容。${operate ? '修改用 {key,set:{nextFollowUp, intent, touched, appendNotes}} 只填改动的栏目，备注只能追加。明确要求清空时用 {key,clear:["nextFollowUp"]}，不可用 null。可同时改人和改日期。' : ""}${lists ? "更新清单成员用 {key,set:{stage,note}}，备注只能追加。" : ""}不要重抄其他行或再次提交已办项。
- ${PROPOSE_TOOL} 会逐项返回 ${statuses}。如实转告，不要替用户确认。
${searchRules(tools)}- ${CALENDAR_RULES}
- 只是问问题、不需要改数据时，查清后直接回答，不要整理操作。
- 回复用户时用简短的中文，像同事交接那样说清楚整理了什么、哪里要留意；不要提到 ${ids} 这类编号和任何链接，不要描述你调用了什么、查了几次，也不要用「工具」「模型」「字段」这类说法。
${moduleEnabled("pool") && !operate ? "- 当前账号不负责外部候选人的联系与跟进；用户要登记联系或调整跟进人时，告诉用户这需要有相应权限的同事来做。\n" : ""}`;
}

/** 每轮都变的页面信息与日期放在最新一句用户的话前面，固定说明因此逐轮不变。 */
function withTurnContext(
	messages: ModelMessage[],
	context: CopilotPageContext,
	today: string,
): ModelMessage[] {
	const latest = messages.at(-1);
	if (latest?.role !== "user" || typeof latest.content !== "string")
		return messages;
	return [
		...messages.slice(0, -1),
		{
			role: "user",
			content: `<page_context>${JSON.stringify(context)}</page_context>
<calendar>${JSON.stringify(calendarReference(today))}</calendar>

${latest.content}`,
		},
	];
}

export function resumeConversation(
	entries: CopilotStoredMessage[],
	text: string,
): CopilotMessage[] {
	const history = entries.filter((m) => m.text.trim());
	const limit = COPILOT_MESSAGES_MAX - 1;
	// 即使中间聊了别的，最近几件没办完的事仍能接上。已办项不占额外的历史位置。
	const pending = history
		.filter((m) => m.proposal && remainingProposalKeys(m.proposal).length)
		.slice(-3);
	const keep = new Set([...pending, ...history.slice(-limit)]);
	for (const old of history.slice(-limit)) {
		if (keep.size <= limit) break;
		if (!pending.includes(old)) keep.delete(old);
	}
	return [
		...history
			.filter((m) => keep.has(m))
			.map(({ id, role, text, refs, proposal, searches }): CopilotMessage => {
				const keys = proposal ? remainingProposalKeys(proposal) : [];
				const offset = text.length - text.trimStart().length;
				const end = offset + COPILOT_MESSAGE_CHARS;
				const cut =
					refs?.find((r) => r.start < end && r.end > end)?.start ?? end;
				const kept = refs
					?.filter((r) => r.start >= offset && r.end <= cut)
					.map((r) => ({ ...r, start: r.start - offset, end: r.end - offset }));
				return {
					role,
					text: text.slice(offset, cut).trimEnd(),
					...(kept?.length ? { refs: kept } : {}),
					searches: searches?.slice(-COPILOT_SEARCHES_MAX),
					proposal: proposal
						? proposal.committed || proposal.committedOps
							? {
									operations: proposal.committedOps ?? proposal.operations,
									committed: proposal.committed,
								}
							: {
									...(keys.length
										? { messageId: id, keys, revision: proposal.revision }
										: {}),
									...remainingProposal(proposal),
									completed: proposal.completed?.map(({ op }) => op),
								}
						: undefined,
				};
			})
			.filter((m) => m.text),
		{ role: "user" as const, text },
	];
}

function modelMessageOf(m: CopilotMessage, index: number): ModelMessage {
	if (m.role !== "assistant" || (!m.proposal && !m.searches?.length))
		return { role: m.role, content: m.text };
	const notes: string[] = [];
	if (m.searches?.length)
		notes.push(`[本轮发起的搜索：${JSON.stringify(m.searches)}]`);
	if (m.proposal) {
		const { committed, completed, operations, ambiguous } = m.proposal;
		if (completed?.length)
			notes.push(`[已处理，不再重复提交：${JSON.stringify(completed)}]`);
		const state = committed
			? `已执行（生效 ${committed.applied}、跳过 ${committed.skipped}、失败 ${committed.failed}）`
			: completed?.length
				? "剩余待确认"
				: "待确认（尚未执行）";
		const keys = m.proposal.keys ?? [];
		const payload = JSON.stringify({
			...(m.proposal.messageId ? { messageId: index + 1 } : {}),
			rows: inDraftOrder([
				...operations.map((op, i) => ({ key: keys[i], op })),
				...(ambiguous ?? []).map(({ draft, reason, candidates }, i) => ({
					key: keys[operations.length + i],
					draft,
					reason,
					candidates,
				})),
			]),
		});
		notes.push(`[本轮整理状态：${state}；内容：${payload}]`);
	}
	return {
		role: "assistant",
		content: `${m.text}\n${notes.join("\n")}`,
	};
}

export type CopilotTurnResult = {
	reply: string;
	refs?: CopilotRef[];
	proposal: CopilotStoredProposal | null;
	resume?: CopilotResume;
};

export type CopilotWatch = {
	signal?: AbortSignal;
	onEvent?: (event: CopilotStreamEvent) => void;
};

export async function runCopilotTurn(
	actor: Actor,
	input: unknown,
	watch: CopilotWatch = {},
): Promise<CopilotTurnResult> {
	assertModuleEnabled("copilot");
	const { messages, context, today, sessionId } = copilotTurnInput.parse(input);
	const activities = new Map<string, CopilotActivity>();
	const emit = (event: CopilotStreamEvent) => {
		if (event.type === "activity")
			activities.set(event.activity.id, {
				...activities.get(event.activity.id),
				...event.activity,
			});
		watch.onEvent?.(event);
	};
	let privateOmitted = false;
	const labels = new Map<string, string>([[PROPOSE_TOOL, PROPOSE_ACTIVITY]]);
	const failed = new Set<string>();

	const codec = new TurnCodec(actor, watch.signal);
	const editor = proposalEditor(actor, sessionId, messages, codec);
	const hooks = {
		codec,
		// 校验也可能等待本地识别，须先排队再解码，避免后发的编辑抢先执行。
		exclusive: inArrivalOrder(),
		progress: (callId: string, detail: string) => {
			const label = activities.get(callId)?.label;
			if (label)
				emit({
					type: "activity",
					activity: { id: callId, label, detail, state: "running" },
				});
		},
		failed: (callId: string) => failed.add(callId),
	};
	const artifact = (kind: string, payload: unknown) => {
		if (kind !== "search") return;
		const search = copilotSearch.safeParse(payload);
		if (search.success) emit({ type: "search", search: search.data });
	};
	const tools: ToolSet = {};
	const queries = queriesFor(actor, "copilot", {
		queries: workspaceQueries(codec),
		zone: ZONE,
	});
	for (const query of queries) {
		labels.set(query.toolName, query.activity);
		const run: ToolRun<z.ZodObject> = (args, ctx) =>
			executeQuery(query, actor, "copilot", args, {
				...ctx,
				artifact,
				zone: ZONE,
			});
		tools[query.toolName] = asAiTool(
			{
				name: query.toolName,
				description: describeQuery(query, actor, "copilot"),
				input: queryInput(query, actor),
				serial: query.serial,
				run,
			},
			hooks,
		);
	}
	const propose = proposeSchemaFor(actor);
	if (propose)
		tools[PROPOSE_TOOL] = asAiTool(
			{
				name: PROPOSE_TOOL,
				description: `编辑一份最多 ${WORKSPACE_OPS_MAX} 行的草稿，返回编辑后的待办和预检状态。用户确认后才执行。`,
				input: propose,
				serial: true,
				run: (input) => editor.apply(input, privateOmitted),
			},
			hooks,
		);

	let streamed = false;
	let pending = "";
	const write = (text: string) => {
		const chunk = codec.render(text);
		if (!chunk.text) return;
		streamed = true;
		emit({ type: "text", ...chunk });
	};
	const onEvent = (event: AgentEvent) => {
		switch (event.type) {
			case "step_start":
				pending = "";
				if (streamed) emit({ type: "text-reset" });
				streamed = false;
				return;
			case "tool_start": {
				const label = labels.get(event.tool) ?? "查看资料";

				emit({
					type: "activity",
					activity: { id: event.callId, label, state: "running" },
				});
				return;
			}
			case "tool_end":
				emit({
					type: "activity",
					activity: {
						id: event.callId,
						label: activities.get(event.callId)?.label ?? "查看资料",
						state: event.ok && !failed.has(event.callId) ? "done" : "failed",
					},
				});
				return;
			case "text_delta": {
				pending += event.text;
				const suffix =
					pending.match(/(?:\[\[[^\]\n]{0,60}\]?|\[|\*{1,2})$/)?.[0] ?? "";
				write(pending.slice(0, pending.length - suffix.length));
				pending = suffix;
				return;
			}
		}
	};

	try {
		const safe = await codec.conversation(messages, context);
		privateOmitted = safe.messages.at(-1)?.text.includes("[[C") ?? false;
		const result = await runAgent({
			privacy: codec.privacy,
			profile: "copilot",
			zone: ZONE,
			tools,
			instructions: instructionsFor(actor, tools),
			messages: withTurnContext(
				safe.messages.map(modelMessageOf),
				safe.context,
				today,
			),
			toolCallConcurrency: READ_CONCURRENCY,
			maxSteps: MAX_STEPS,
			abortSignal: watch.signal,
			...(watch.onEvent ? { stream: true, onEvent } : {}),
		});
		watch.signal?.throwIfAborted();
		const { proposal = null, resume } = editor.current() ?? {};
		if (pending) write(pending);
		const { text: reply, refs } = codec.render(result.text.trim());
		return {
			reply: reply || draftReply(proposal),
			...(resume ? { resume } : {}),
			...(refs ? { refs } : {}),
			proposal,
		};
	} catch (error) {
		watch.signal?.throwIfAborted();
		if (error instanceof PrivacyUnavailable)
			throw new DomainError(error.message);
		console.error("AI 助手调用失败", {
			reason: endpointFault(error) ?? "invalid-response",
		});
		const latest = editor.current();
		if (latest) return { reply: draftReply(latest.proposal), ...latest };
		throw new DomainError(FAILED);
	}
}
