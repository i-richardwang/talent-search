import "@tanstack/react-start/server-only";
import { errorTrace } from "#/kernel/errors";
import { eventStream } from "./event-stream";

/** 运行事件的 SSE 回应：每条带 seq。订阅出错时照常关流，客户端会带着最后的 seq 重连续读。 */
export function runEventStream(
	request: Request,
	follow: (
		send: (seq: number, event: unknown) => void,
		signal: AbortSignal,
	) => Promise<void>,
	{ prelude, keepaliveMs }: { prelude?: unknown; keepaliveMs?: number } = {},
): Response {
	return eventStream(
		request,
		async (send, signal) => {
			if (prelude !== undefined) send(prelude);
			try {
				await follow((seq, event) => send(event, seq), signal);
			} catch (error) {
				if (!signal.aborted)
					console.error("运行事件流中断：", errorTrace(error));
			}
		},
		keepaliveMs,
	);
}
