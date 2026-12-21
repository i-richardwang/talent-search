import "@tanstack/react-start/server-only";
import { gate } from "#/kernel/concurrent";
import { positiveInt } from "#/platform/ai/endpoint";

let shared: ReturnType<typeof gate> | undefined;

/** 进程级经历核验请求并发上限，防止多用户并发查询打满模型端点。 */
export function readGate<T>(
	work: () => Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	shared ??= gate(positiveInt(process.env.LLM_ASSESS_CONCURRENCY, 16));
	return shared(work, signal);
}
