import "@tanstack/react-start/server-only";
import { gate } from "#/kernel/concurrent";
import { positiveInt } from "#/platform/ai/endpoint";

/** 首次重问一次：读经历与评分交回的编号对不上时不收这份结论。 */
export const SEGMENT_ATTEMPTS = 2;

let shared: ReturnType<typeof gate> | undefined;

/** 进程级读经历/评分请求并发上限，防止多用户并发查询打满模型端点。 */
export function readGate<T>(work: () => Promise<T>): Promise<T> {
	shared ??= gate(positiveInt(process.env.LLM_READ_CONCURRENCY, 8));
	return shared(work);
}
