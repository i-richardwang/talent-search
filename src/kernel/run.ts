/** 归发起人私有的运行；其余是没有发起人的系统任务。 */
export const OWNED_RUN_KINDS = [
	"search_compile",
	"copilot",
	"resume_import",
] as const;
export const SYSTEM_RUN_KINDS = ["sync", "derive", "review"] as const;
export const RUN_KINDS = [...OWNED_RUN_KINDS, ...SYSTEM_RUN_KINDS] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export const RUN_STATUSES = ["running", "done", "stopped", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export type RunTerminal = Exclude<RunStatus, "running">;

/** 租约过期的运行记下的原因：进程崩溃或被杀，来不及写结束状态。 */
export const RUN_INTERRUPTED = "interrupted";

/** seq 在一次运行内从 1 递增；订阅方断线后带上已收到的最大 seq 续读。 */
export type RunEvent = { seq: number; type: string; payload: unknown };

/** 结束事件的类型就是结束状态，一次运行只有一条，也是最后一条。 */
export function isTerminalEvent(type: string): type is RunTerminal {
	return type === "done" || type === "stopped" || type === "failed";
}

export type RunOutcome = {
	result?: unknown;
	error?: string | null;
};

export function afterSeqOf(raw: string | null | undefined): number {
	const seq = Number(raw);
	return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
}
