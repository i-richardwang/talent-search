import "@tanstack/react-start/server-only";
import { APICallError, tool } from "ai";
import { z } from "zod";
import { type ModelProfile, profileZone } from "#/platform/ai/router";
import { type AgentFault, runAgent } from "#/platform/ai/runtime";
import type { ModelCallRecord } from "#/platform/ai/telemetry";

const LIMITS = { timeoutMs: 20_000, retries: 0, maxOutputTokens: 1_024 };
const REFUSAL_MAX = 200;

export type ModelFacts = {
	latencyMs: number;
	/** truncated：输出上限用完了还没调用工具，多半耗在思考上。 */
	fault: AgentFault | "truncated" | null;
	/** 端点拒绝时的状态码与说明。 */
	refusal: string | null;
	/** 端点没有回报时为 null。 */
	reasoningTokens: number | null;
	reasoned: boolean;
};

/** 用正式调用的同一条路径发一次合成的工具调用，看端点通不通、思考开关有没有生效；不含任何业务数据，也不重发。 */
export async function probeModel(profile: ModelProfile): Promise<ModelFacts> {
	let measured: ModelCallRecord<AgentFault> | undefined;
	let truncated = false;
	let refusal: string | null = null;
	try {
		const { violated, finishReason } = await runAgent({
			profile,
			zone: profileZone(profile),
			instructions: "你在做连通性检查，算出结果后调用 confirm 提交。",
			// 复读一词太简单，推理模型常常跳过思考，漏检没生效的关思考开关；加一道两步算术才测得出。
			prompt:
				"甲比乙大 3 岁，丙比甲小 5 岁，今年乙 20 岁。丙今年几岁？调用 confirm 提交 answer。",
			tools: {
				confirm: tool({
					description: "提交结果",
					inputSchema: z.object({ answer: z.number() }),
					execute: async () => "ok",
				}),
			},
			toolChoice: "required",
			maxSteps: 1,
			limits: LIMITS,
			onMeasured: (record) => {
				measured = record;
			},
		});
		truncated = violated && finishReason === "length";
	} catch (error) {
		if (!measured) throw error;
		if (APICallError.isInstance(error) && error.statusCode !== undefined)
			refusal = `HTTP ${error.statusCode}，${error.message.slice(0, REFUSAL_MAX)}`;
	}
	if (!measured) throw new Error("没有量到这次调用");
	const { latencyMs, reasoned, usage, fault } = measured;
	return {
		latencyMs,
		fault: truncated ? "truncated" : fault,
		refusal,
		reasoningTokens: usage.reasoningTokens,
		reasoned,
	};
}
