import "@tanstack/react-start/server-only";
import { APICallError } from "ai";

export function positiveInt(value: string | undefined, fallback: number) {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const FIRST_DELAY_MS = 2_000;
const RETRY_AFTER_MAX_MS = 60_000;

/** 按单次 HTTP 请求粒度重试（调用方须将 SDK 的 maxRetries 设为 0），确保多步对话或分批嵌入仅重发失败的那一步。 */
export function endpointPolicy({
	timeoutMs,
	retries,
}: {
	timeoutMs: number;
	retries: number;
}): typeof fetch {
	let limitMs = timeoutMs;
	for (let attempt = 0; attempt < retries; attempt++)
		limitMs += timeoutMs + Math.max(RETRY_AFTER_MAX_MS, backoff(attempt));
	const request: typeof fetch = async (input, init) => {
		const caller = init?.signal ?? undefined;
		const deadline = AbortSignal.timeout(limitMs);
		const lifetime = caller ? AbortSignal.any([caller, deadline]) : deadline;
		for (let attempt = 0; ; attempt++) {
			lifetime.throwIfAborted();
			const own = AbortSignal.timeout(timeoutMs);
			const signal = AbortSignal.any([lifetime, own]);
			let wait: number;
			try {
				const response = await fetch(input, { ...init, signal });
				if (attempt >= retries || !retryable(response.status)) return response;
				wait = delayOf(response, attempt);
				await response.body?.cancel();
			} catch (error) {
				if (lifetime.aborted || attempt >= retries) throw error;
				if (isTimeout(error)) continue;
				// Fetch 规范下网络连接/DNS 失败均抛出 TypeError
				if (!(error instanceof TypeError)) throw error;
				wait = backoff(attempt);
			}
			await sleep(wait, lifetime);
		}
	};
	return request;
}

function backoff(attempt: number): number {
	return FIRST_DELAY_MS * 2 ** attempt;
}

function retryable(status: number) {
	return status === 408 || status === 409 || status === 429 || status >= 500;
}

function isTimeout(error: unknown) {
	return error instanceof Error && error.name === "TimeoutError";
}

function delayOf(response: Response, attempt: number) {
	const fallback = backoff(attempt);
	const ms = Number.parseFloat(response.headers.get("retry-after-ms") ?? "");
	if (ms >= 0 && ms <= RETRY_AFTER_MAX_MS) return ms;
	const after = response.headers.get("retry-after");
	if (!after) return fallback;
	const seconds = Number.parseFloat(after);
	const wait = Number.isNaN(seconds)
		? Date.parse(after) - Date.now()
		: seconds * 1000;
	return wait >= 0 && wait <= RETRY_AFTER_MAX_MS ? wait : fallback;
}

async function sleep(ms: number, signal: AbortSignal | undefined) {
	let abort: (() => void) | undefined;
	try {
		await new Promise<void>((resolve, reject) => {
			if (signal?.aborted) return reject(signal.reason);
			const timer = setTimeout(resolve, ms);
			abort = () => {
				clearTimeout(timer);
				reject(signal?.reason);
			};
			signal?.addEventListener("abort", abort, { once: true });
		});
	} finally {
		if (abort) signal?.removeEventListener("abort", abort);
	}
}

export type EndpointFault = "unreachable" | "rejected";

export function endpointFault(error: unknown): EndpointFault | null {
	for (let current = error; current instanceof Error; current = current.cause) {
		if (current.name === "TimeoutError") return "unreachable";
		if (APICallError.isInstance(current))
			return current.statusCode === undefined ? "unreachable" : "rejected";
	}
	return null;
}

/** 未配置时不改请求体以避免标准端点拒收未知字段；同时发送 enable_thinking 与 thinking.type 以兼容 SiliconFlow/DeepSeek 等网关。 */
export function thinkingSwitch(setting: string | undefined) {
	if (!setting) return {};
	const on = setting === "true";
	return {
		transformRequestBody: (body: Record<string, unknown>) => ({
			...body,
			enable_thinking: on,
			thinking: { type: on ? "enabled" : "disabled" },
		}),
	};
}
