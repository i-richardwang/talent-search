import "@tanstack/react-start/server-only";
import type { TrustZone } from "#/kernel/trust-zones";
import type { ModelProfile } from "./router";

/** 一次模型调用（多步对话或结构化抽取整个算一次）的度量。只有计数与枚举，不含提示词、回答或任何人员信息。 */
export type ModelCallRecord<Fault extends string = string> = {
	operation: "agent" | "structured";
	profile: ModelProfile;
	zone: TrustZone;
	model: string;
	/** 模型答复的次数：多步对话的步数，或结构化抽取连同纠正重答的次数。 */
	steps: number;
	/** 因超时、限流、5xx 或连接失败重发的请求数。 */
	retries: number;
	/** 工具参数 JSON 修复过才读得懂。 */
	repaired: boolean;
	latencyMs: number;
	/** 端点没有回报用量时为 null，与用量为 0 区分。 */
	usage: {
		inputTokens: number | null;
		outputTokens: number | null;
		cachedTokens: number | null;
	};
	fault: Fault | null;
};

type Observer = (record: ModelCallRecord) => void;

let observer: Observer | null = null;

/** 登记唯一的观察者；传 null 撤下。缺省没有观察者，什么都不记。 */
export function observeModelCalls(next: Observer | null): void {
	observer = next;
}

/** 观察者出错不影响这次调用的结果。 */
export function reportModelCall(record: ModelCallRecord): void {
	try {
		observer?.(record);
	} catch (error) {
		console.error("模型调用的度量没能送出：", error);
	}
}
