import "@tanstack/react-start/server-only";
import { errorTrace } from "#/kernel/errors";

const KEEPALIVE_MS = 15_000;

/** 发一条事件；seq 写成 SSE 的 id，断线重连时客户端用它续读。 */
export type SendEvent = (event: unknown, seq?: number) => void;

/**
 * SSE 回应的共用底层：produce 边做边发，做完即关流，抛错则记日志并断流。
 * 没有事件时每 15 秒发一行注释保活，免得代理把空闲连接掐掉；
 * 请求断开或读的一方取消时中止 signal，由 produce 自己停手。
 */
export function eventStream(
	request: Request,
	produce: (send: SendEvent, signal: AbortSignal) => Promise<void>,
	keepaliveMs = KEEPALIVE_MS,
): Response {
	const encoder = new TextEncoder();
	const stop = new AbortController();
	let end = () => false;
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			const write = (text: string) => {
				if (!closed) controller.enqueue(encoder.encode(text));
			};
			const keepalive = setInterval(() => write(": ping\n\n"), keepaliveMs);
			// 读的一方取消后流已经关了，只收拾订阅，不能再关一次。
			end = () => {
				if (closed) return false;
				closed = true;
				clearInterval(keepalive);
				request.signal.removeEventListener("abort", close);
				stop.abort();
				return true;
			};
			const close = () => {
				if (end()) controller.close();
			};
			if (request.signal.aborted) return close();
			request.signal.addEventListener("abort", close, { once: true });
			produce((event, seq) => {
				const id = seq === undefined ? "" : `id: ${seq}\n`;
				write(`${id}data: ${JSON.stringify(event)}\n\n`);
			}, stop.signal).then(close, (error) => {
				if (!stop.signal.aborted)
					console.error("事件流异常：", errorTrace(error));
				if (end()) controller.error(new Error("事件流中断"));
			});
		},
		cancel() {
			end();
		},
	});
	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-store, no-transform",
			"x-accel-buffering": "no",
		},
	});
}
