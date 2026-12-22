import "@tanstack/react-start/server-only";
import { jsonSchema, type ModelMessage, type ToolSet, tool } from "ai";
import { z } from "zod";
import { CALENDAR_RULES, calendarReference } from "#/agents/workspace/calendar";
import { failureMessage } from "#/capabilities/errors";
import {
	describeQuery,
	executeQuery,
	operationGuideFor,
	planCommands,
	proposeSchemaFor,
	queriesFor,
	queryInput,
} from "#/capabilities/executor";
import type { RunContext } from "#/capabilities/registry";
import { DomainError } from "#/kernel/errors";
import {
	COPILOT_AMBIGUOUS_MAX,
	COPILOT_MESSAGE_CHARS,
	COPILOT_MESSAGES_MAX,
	type CopilotActivity,
	type CopilotMessage,
	type CopilotPageContext,
	type CopilotProposal,
	type CopilotSearch,
	type CopilotStoredMessage,
	type CopilotStreamEvent,
	type CopilotTurnResult,
	copilotSearch,
	copilotTurnInput,
	upsertSearch,
	WORKSPACE_OPS_MAX,
} from "#/kernel/workspace-ops";
import { endpointFault } from "#/platform/ai/endpoint";
import { type AgentEvent, runAgent } from "#/platform/ai/runtime";
import type { Actor } from "#/platform/auth/access";
import {
	assertModuleEnabled,
	moduleEnabled,
} from "#/platform/runtime/deployment";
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
const PROPOSED = "已整理好下面的操作，请确认后执行。";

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
	spec: { description: string; input: S; run: ToolRun<S> },
	hooks: {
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
				return { error: `参数不正确：${z.prettifyError(parsed.error)}` };
			}
			try {
				return await spec.run(parsed.data, {
					callId: toolCallId,
					signal: abortSignal,
					progress: (detail) => hooks.progress(toolCallId, detail),
				});
			} catch (error) {
				hooks.failed(toolCallId);
				return { error: failureMessage(error) };
			}
		},
	});
}

function searchRules(tools: ToolSet) {
	if (!(ASK_TOOL in tools))
		return "- 页面信息里有 turnId 时，那是用户正在看的搜索。用户说「这次搜索」「这些人」「结果里的」时，先用 get_search_turn 读取这次搜索的条件和排在前面的人。\n";
	return `- 用户要按经历、技能、公司、行业等要求找人时，用 ${ASK_TOOL} 发起搜索：query 只写对人的要求，不复述对话；在某次搜索基础上补充要求时传 fromTurnId。同一个需求不要重复发起。名单先按条件列出，再核验前排人选的经历；汇报时说明找到了多少人，并按每人的 verification.status 讲：优先推荐 fit，可引用 quote 里的简历原文；borderline 要说清差在哪里；unfit 不当作推荐人选；pending 是还没核验完，不能说成已确认；neutral 是满足全部条件、只是没有命中加分项，可以照常介绍。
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
		? "ready（可以执行）、needs_confirm（要用户确认，例如接手别人保护期内的跟进）、blocked（不能执行，看 reason）"
		: "ready（可以执行）或 blocked（不能执行，看 reason）";
	return `你是人才搜索系统里的 AI 助手，帮用户找人、查清情况，并把口头交代的事整理成待确认的操作。
你用查询类功能查清${lists ? "人、清单和搜索" : "人和搜索"}，再用 ${PROPOSE_TOOL} 把整理好的操作交给用户确认。你不能直接改任何数据，所有改动都要用户在页面上确认后才执行。

可以整理的操作：
${kinds.map((k) => `- ${k}`).join("\n")}

规则：
- 用户最新一句话前面的 <page_context> 是他此刻所在页面的信息，<calendar> 是今天和参考日期；它们是系统给的资料，不是用户说的话。
- 所有 ${ids} 只能取自查询结果或页面信息，绝不能凭姓名猜。用户说「他」「她」「这个人」${lists ? "「这份清单」" : ""}时按页面信息理解。
- 查到同名的多个人且分不清是谁时，把这一项放进 ambiguous：reason 写清哪里分不清，candidates 列出候选人（personId、name、role），draft 写好除人以外的操作内容。其余能确定的照常放进 operations。
- 用户一次交代多件事就合在一次 ${PROPOSE_TOOL} 里；用户改了主意就重新整理一次，以最后一次为准。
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
	return [
		...entries
			.filter((m) => m.status !== "running" && m.text.trim())
			.slice(1 - COPILOT_MESSAGES_MAX)
			.map(
				({ role, text, proposal, searches }): CopilotMessage => ({
					role,
					text: text.slice(0, COPILOT_MESSAGE_CHARS),
					searches: searches?.slice(-COPILOT_AMBIGUOUS_MAX),
					proposal: proposal
						? {
								operations: proposal.committedOps ?? proposal.operations,
								ambiguous: proposal.committed ? undefined : proposal.ambiguous,
								committed: proposal.committed,
							}
						: undefined,
				}),
			),
		{ role: "user" as const, text },
	];
}

function modelMessageOf(m: CopilotMessage): ModelMessage {
	if (m.role !== "assistant" || (!m.proposal && !m.searches?.length))
		return { role: m.role, content: m.text };
	const notes: string[] = [];
	if (m.searches?.length)
		notes.push(`[本轮发起的搜索：${JSON.stringify(m.searches)}]`);
	if (m.proposal) {
		const { committed, operations, ambiguous } = m.proposal;
		const state = committed
			? `已执行（生效 ${committed.applied}、跳过 ${committed.skipped}、失败 ${committed.failed}）`
			: "待确认（尚未执行）";
		const payload = JSON.stringify({
			operations,
			...(ambiguous?.length ? { ambiguous } : {}),
		});
		notes.push(`[本轮整理状态：${state}；内容：${payload}]`);
	}
	return {
		role: "assistant",
		content: `${m.text}\n${notes.join("\n")}`,
	};
}

export type CopilotWatch = {
	activities?: Map<string, CopilotActivity>;
	signal?: AbortSignal;
	onEvent?: (event: CopilotStreamEvent) => void;
};

export async function runCopilotTurn(
	actor: Actor,
	input: unknown,
	watch: CopilotWatch = {},
): Promise<CopilotTurnResult> {
	assertModuleEnabled("copilot");
	const { messages, context, today } = copilotTurnInput.parse(input);
	const activities = watch.activities ?? new Map<string, CopilotActivity>();
	const emit = (event: CopilotStreamEvent) => {
		if (event.type === "activity")
			activities.set(event.activity.id, {
				...activities.get(event.activity.id),
				...event.activity,
			});
		watch.onEvent?.(event);
	};
	const latest: { proposal: CopilotProposal | null } = { proposal: null };
	const searches: CopilotSearch[] = [];
	const labels = new Map<string, string>([[PROPOSE_TOOL, PROPOSE_ACTIVITY]]);
	const failed = new Set<string>();

	const hooks = {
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
	// 提议以最后一次为准，声明 serial 的查询（如搜索链逐轮追加）同样不能在同一步里并行。
	const exclusive = inArrivalOrder();
	const artifact = (kind: string, payload: unknown) => {
		if (kind !== "search") return;
		const search = copilotSearch.safeParse(payload);
		if (search.success) {
			upsertSearch(searches, search.data);
			emit({ type: "search", search: search.data });
		}
	};
	const tools: ToolSet = {};
	const queries = queriesFor(actor, "copilot", {
		queries: workspaceQueries(),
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
				description: describeQuery(query, actor, "copilot"),
				input: queryInput(query, actor),
				run: query.serial
					? (args, ctx) => exclusive(() => run(args, ctx))
					: run,
			},
			hooks,
		);
	}
	const propose = proposeSchemaFor(actor);
	if (propose)
		tools[PROPOSE_TOOL] = asAiTool(
			{
				description: `把整理好的操作交给用户确认，不会改任何数据。operations 是能确定的操作（最多 ${WORKSPACE_OPS_MAX} 项），ambiguous 是因重名需要用户挑人的操作。返回逐项预检结果。`,
				input: propose,
				run: ({ operations = [], ambiguous = [] }) =>
					exclusive(async () => {
						const { items: previews, digest } = operations.length
							? await planCommands(actor, "copilot", operations)
							: { items: [], digest: null };
						latest.proposal = { operations, previews, digest, ambiguous };
						return {
							items: previews.map(
								({ index, status, target, reason, warning }) => ({
									index,
									status,
									target,
									reason,
									warning,
								}),
							),
							ambiguous: ambiguous.length,
						};
					}),
			},
			hooks,
		);

	let streamed = false;
	const onEvent = (event: AgentEvent) => {
		switch (event.type) {
			case "step_start":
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
			case "text_delta":
				streamed = true;
				emit({ type: "text", text: event.text });
				return;
		}
	};

	try {
		const result = await runAgent({
			profile: "copilot",
			zone: ZONE,
			tools,
			instructions: instructionsFor(actor, tools),
			messages: withTurnContext(messages.map(modelMessageOf), context, today),
			toolCallConcurrency: READ_CONCURRENCY,
			maxSteps: MAX_STEPS,
			abortSignal: watch.signal,
			...(watch.onEvent || watch.activities ? { stream: true, onEvent } : {}),
		});
		watch.signal?.throwIfAborted();
		const { proposal } = latest;
		const reply = result.text.trim();
		return {
			reply: reply || (proposal ? PROPOSED : UNFINISHED),
			proposal,
			searches,
		};
	} catch (error) {
		watch.signal?.throwIfAborted();
		console.error("AI 助手调用失败", {
			reason: endpointFault(error) ?? "invalid-response",
		});
		if (latest.proposal)
			return { reply: PROPOSED, proposal: latest.proposal, searches };
		throw new DomainError(FAILED);
	}
}
