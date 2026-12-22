import "@tanstack/react-start/server-only";

const KEEPALIVE_MS = 15_000;

type Send = (seq: number, event: unknown) => void;

/**
 * 运行事件的 SSE 回应：每条带 id（seq），断线重连时客户端用它续读；
 * 没有事件时每 15 秒发一行注释保活，免得代理把空闲连接掐掉。follow 结束即关流。
 */
export function runEventStream(
	request: Request,
	follow: (send: Send, signal: AbortSignal) => Promise<void>,
	{
		prelude,
		keepaliveMs = KEEPALIVE_MS,
	}: { prelude?: unknown; keepaliveMs?: number } = {},
): Response {
	const encoder = new TextEncoder();
	const stop = new AbortController();
	let end = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			const write = (text: string) => {
				if (!closed) controller.enqueue(encoder.encode(text));
			};
			const keepalive = setInterval(() => write(": ping\n\n"), keepaliveMs);
			const settle = () => {
				if (closed) return false;
				closed = true;
				clearInterval(keepalive);
				request.signal.removeEventListener("abort", close);
				stop.abort();
				return true;
			};
			const close = () => {
				if (settle()) controller.close();
			};
			// 读的一方取消后流已经关了，只收拾订阅，不能再关一次。
			end = settle;
			if (request.signal.aborted) return close();
			request.signal.addEventListener("abort", close, { once: true });
			if (prelude !== undefined) write(`data: ${JSON.stringify(prelude)}\n\n`);
			follow(
				(seq, event) => write(`id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`),
				stop.signal,
			)
				.catch((error) => {
					if (!closed) console.error("运行事件流中断：", error);
				})
				.finally(close);
		},
		cancel() {
			end();
		},
	});
	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache, no-transform",
			"x-accel-buffering": "no",
		},
	});
}
