import "@tanstack/react-start/server-only";
import { gate } from "#/kernel/concurrent";
import { verificationConcurrency } from "#/platform/ai/router";

let shared: ReturnType<typeof gate> | undefined;

/** 进程级经历核验请求并发上限，防止多用户并发查询打满模型端点。 */
export function readGate<T>(
	work: () => Promise<T>,
	signal?: AbortSignal,
): Promise<T> {
	shared ??= gate(verificationConcurrency().requests);
	return shared(work, signal);
}
