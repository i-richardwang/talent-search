import "@tanstack/react-start/server-only";
import { APICallError, tool } from "ai";
import { z } from "zod";
import { ASSESS_RUBRIC } from "#/kernel/search/verification";
import { type ModelProfile, profileZone } from "#/platform/ai/router";
import {
	type AgentFault,
	IncompleteStream,
	runAgent,
	runStructuredStream,
	Unanswered,
} from "#/platform/ai/runtime";
import type { ModelCallRecord } from "#/platform/ai/telemetry";
import { WorkspacePrivacy } from "#/platform/ai/workspace-privacy";
import { assessmentElement } from "./search/assess";

const LIMITS = { timeoutMs: 20_000, retries: 0, maxOutputTokens: 1_024 };
const REFUSAL_MAX = 200;

export type ModelFacts = {
	latencyMs: number;
	/** truncated：输出上限用完了还没交付，多半耗在思考上。 */
	fault: AgentFault | "truncated" | null;
	/** 端点拒绝时的状态码与说明。 */
	refusal: string | null;
	/** 端点没有回报时为 null。 */
	reasoningTokens: number | null;
	reasoned: boolean;
};

/** 用对应协议发一次合成请求，不含业务数据。 */
export async function probeModel(profile: ModelProfile): Promise<ModelFacts> {
	let measured: ModelCallRecord<AgentFault> | undefined;
	let truncated = false;
	let refusal: string | null = null;
	const onMeasured = (record: ModelCallRecord<AgentFault>) => {
		measured = record;
	};
	try {
		if (profile === "assess") {
			const pending = new Set([371, 824]);
			const failure = "未收到两个不同编号的结构化结果";
			await runStructuredStream({
				profile,
				zone: "blind",
				instructions: ASSESS_RUBRIC,
				prompt: JSON.stringify({
					criterion: "负责设备巡检",
					segments: [
						{ n: 371, text: "岗位：设备巡检员" },
						{ n: 824, text: "岗位：文案编辑" },
					],
				}),
				count: pending.size,
				element: assessmentElement,
				onElement: ({ n }) => {
					if (!pending.delete(n)) throw new Unanswered(failure);
				},
				limits: LIMITS,
				onMeasured,
				failure,
			});
		} else {
			const { violated, finishReason } = await runAgent({
				profile,
				zone: profileZone(profile),
				privacy: new WorkspacePrivacy(),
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
				onMeasured,
			});
			truncated = violated && finishReason === "length";
		}
	} catch (error) {
		if (!measured) throw error;
		truncated = error instanceof IncompleteStream && error.reason === "length";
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
