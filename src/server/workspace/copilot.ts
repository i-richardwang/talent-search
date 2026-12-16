import "@tanstack/react-start/server-only";
import {
	generateText,
	isStepCount,
	jsonSchema,
	type ModelMessage,
	type ToolSet,
	tool,
} from "ai";
import { z } from "zod";
import { assertModuleEnabled, moduleEnabled } from "#/lib/deployment.server";
import { calendarAnchors } from "#/lib/format";
import {
	COPILOT_AMBIGUOUS_MAX,
	type CopilotMessage,
	type CopilotPageContext,
	type CopilotProposal,
	type CopilotTurnResult,
	copilotAmbiguous,
	copilotOp,
	copilotTurnInput,
	WORKSPACE_OPS_MAX,
} from "#/lib/workspace-ops";
import type { Actor } from "../access";
import { copilotModel } from "../chat";
import { endpointFault } from "../endpoint";
import { failureMessage } from "./errors";
import { operationGuideFor, previewOperations } from "./ops";
import { readToolsFor, type ToolBody } from "./tools";

const PROPOSE_TOOL = "propose_operations";
const MAX_STEPS = 12;

const proposeInput = z
	.object({
		operations: z.array(copilotOp).max(WORKSPACE_OPS_MAX).optional(),
		ambiguous: z.array(copilotAmbiguous).max(COPILOT_AMBIGUOUS_MAX).optional(),
	})
	.refine(
		(v) => Boolean(v.operations?.length || v.ambiguous?.length),
		"operations 与 ambiguous 至少一项不能为空",
	)
	.refine(
		(v) =>
			(v.operations?.length ?? 0) + (v.ambiguous?.length ?? 0) <=
			WORKSPACE_OPS_MAX,
		`单次最多整理 ${WORKSPACE_OPS_MAX} 项操作`,
	);

const FAILED = "整理助手暂时没有回应，请稍后再试";
const UNFINISHED = "这件事没能整理完，请换个说法，或拆成几件小事分别告诉我。";
const PROPOSED = "已整理好下面的操作，请确认后执行。";

type Args = Record<string, unknown>;

function asAiTool<S extends z.ZodType>(spec: {
	description: string;
	input: S;
	run: (args: z.output<S>) => Promise<ToolBody>;
}) {
	return tool({
		description: spec.description,
		inputSchema: jsonSchema<Args>(
			z.toJSONSchema(spec.input, { io: "input", unrepresentable: "any" }),
		),
		execute: async (args) => {
			const parsed = spec.input.safeParse(args);
			if (!parsed.success)
				return { error: `参数不正确：${z.prettifyError(parsed.error)}` };
			try {
				return await spec.run(parsed.data);
			} catch (error) {
				return { error: failureMessage(error) };
			}
		},
	});
}

function instructionsFor(
	actor: Actor,
	context: CopilotPageContext,
	today: string,
) {
	const lists = actor.abilities["list:write"];
	const operate = actor.abilities["pool:operate"];
	const kinds = operationGuideFor(actor, "copilot");
	const ids = [
		"personId",
		...(lists ? ["listId"] : []),
		...(operate ? ["touchId", "userId"] : []),
	].join("、");
	const statuses = operate
		? "ready（可以执行）、needs_confirm（要用户确认，例如接手别人保护期内的跟进）、blocked（不能执行，看 reason）"
		: "ready（可以执行）或 blocked（不能执行，看 reason）";
	return `你是人才搜索系统里的整理助手，帮用户把口头交代的事整理成待确认的操作。
你能做的只有两件事：用查询类功能查清${lists ? "人和清单" : "人"}，再用 ${PROPOSE_TOOL} 把整理好的操作交给用户确认。你不能直接改任何数据，所有改动都要用户在页面上确认后才执行。

可以整理的操作：
${kinds.map((k) => `- ${k}`).join("\n")}

规则：
- 所有 ${ids} 只能取自查询结果或下方页面信息，绝不能凭姓名猜。用户说「他」「她」「这个人」${lists ? "「这份清单」" : ""}时按页面信息理解。
- 查到同名的多个人且分不清是谁时，把这一项放进 ambiguous：reason 写清哪里分不清，candidates 列出候选人（personId、name、role），draft 写好除人以外的操作内容。其余能确定的照常放进 operations。
- 用户一次交代多件事就合在一次 ${PROPOSE_TOOL} 里；用户改了主意就重新整理一次，以最后一次为准。
- ${PROPOSE_TOOL} 会逐项返回 ${statuses}。如实转告，不要替用户确认。
- 日期一律用 YYYY-MM-DD。一周从周一开始；「下周」指下一个自然周，「下月中旬」取下月 15 日。今天和这两个参考日期见下方。
- 只是问问题、不需要改数据时，查清后直接回答，不要整理操作。
- 回复用户时用简短的中文，像同事交接那样说清楚整理了什么、哪里要留意；不要提到 ${ids} 这类编号，不要描述你调用了什么、查了几次，也不要用「工具」「模型」「字段」这类说法。
${moduleEnabled("pool") && !operate ? "- 当前账号不负责外部候选人的联系与跟进；用户要登记联系或调整跟进人时，告诉用户这需要有相应权限的同事来做。\n" : ""}
页面信息：${JSON.stringify(context)}
日期参考：${JSON.stringify({ today, ...calendarAnchors(today) })}`;
}

function modelMessageOf(m: CopilotMessage): ModelMessage {
	if (m.role !== "assistant" || !m.proposal)
		return { role: m.role, content: m.text };
	const { committed, operations, ambiguous } = m.proposal;
	const state = committed
		? `已执行（生效 ${committed.applied}、跳过 ${committed.skipped}、失败 ${committed.failed}）`
		: "待确认（尚未执行）";
	const payload = JSON.stringify({
		operations,
		...(ambiguous?.length ? { ambiguous } : {}),
	});
	return {
		role: "assistant",
		content: `${m.text}\n[本轮整理状态：${state}；内容：${payload}]`,
	};
}

/**
 * 站内整理助手的一轮对话。直接复用工作台的只读工具定义，另给一个只做预检的提议功能；
 * 写入只能由用户在页面确认后经 commitWorkspaceOps 提交。
 * 模型调用不在任何事务或语料写者锁内，读与预检各自开短的只读快照。
 */
export async function runCopilotTurn(
	actor: Actor,
	input: unknown,
): Promise<CopilotTurnResult> {
	assertModuleEnabled("copilot");
	const { messages, context, today } = copilotTurnInput.parse(input);
	const latest: { proposal: CopilotProposal | null } = { proposal: null };
	const tools: ToolSet = {};
	for (const def of readToolsFor(actor))
		tools[def.name] = asAiTool({
			description: def.description,
			input: def.input,
			run: (args) => def.run(actor, args),
		});
	tools[PROPOSE_TOOL] = asAiTool({
		description: `把整理好的操作交给用户确认，不会改任何数据。operations 是能确定的操作（最多 ${WORKSPACE_OPS_MAX} 项），ambiguous 是因重名需要用户挑人的操作。返回逐项预检结果。`,
		input: proposeInput,
		run: async ({ operations = [], ambiguous = [] }) => {
			const previews = operations.length
				? await previewOperations(actor, operations)
				: [];
			latest.proposal = { operations, previews, ambiguous };
			return {
				items: previews.map(({ index, status, target, reason, warning }) => ({
					index,
					status,
					target,
					reason,
					warning,
				})),
				ambiguous: ambiguous.length,
			};
		},
	});
	try {
		const { model, timeoutMs } = copilotModel();
		const result = await generateText({
			model,
			tools,
			instructions: instructionsFor(actor, context, today),
			messages: messages.map(modelMessageOf),
			temperature: 0,
			maxRetries: 0,
			timeout: { stepMs: timeoutMs, totalMs: timeoutMs * 3 },
			toolCallConcurrency: 1,
			stopWhen: [isStepCount(MAX_STEPS)],
		});
		const { proposal } = latest;
		const reply = result.text.trim();
		return { reply: reply || (proposal ? PROPOSED : UNFINISHED), proposal };
	} catch (error) {
		console.error("整理助手调用失败", {
			reason: endpointFault(error) ?? "invalid-response",
		});
		if (latest.proposal) return { reply: PROPOSED, proposal: latest.proposal };
		throw new Error(FAILED);
	}
}
