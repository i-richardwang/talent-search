import "@tanstack/react-start/server-only";
import { runCopilotTurn } from "#/agents/workspace/copilot";
import { failureMessage } from "#/capabilities/errors";
import {
	type CopilotStreamEvent,
	type CopilotTurnInput,
	copilotTurnInput,
} from "#/kernel/workspace-ops";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/mcp-guard";
import { readBody } from "#/platform/http/request-body";
import { moduleEnabled } from "#/platform/runtime/deployment";

export const COPILOT_BODY_BYTES = 512 * 1024;

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/**
 * 站内整理助手的流式入口：凭网页登录会话，只收同源请求；整理过程以 SSE 推回，
 * 页面断开或点停止即中止模型调用与其中发起的搜索。
 */
export async function handleCopilotStream(request: Request): Promise<Response> {
	if (!moduleEnabled("copilot")) return new Response(null, { status: 404 });
	const foreign = rejectForeignOrigin(request);
	if (foreign) return foreign;
	let actor: Actor;
	try {
		actor = await requireViewer(request.headers, "copilot:use");
	} catch (error) {
		if (error instanceof Response) return error;
		throw error;
	}
	const body = await readBody(request, COPILOT_BODY_BYTES);
	if (body === null) return new Response("内容太长", { status: 413 });
	const input = copilotTurnInput.safeParse(parseJson(body));
	if (!input.success) return new Response("请求内容不正确", { status: 400 });
	return eventStream(actor, input.data, request.signal);
}

function eventStream(
	actor: Actor,
	input: CopilotTurnInput,
	disconnected: AbortSignal,
): Response {
	const encoder = new TextEncoder();
	const cancelled = new AbortController();
	const signal = AbortSignal.any([disconnected, cancelled.signal]);
	let open = true;
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: CopilotStreamEvent) => {
				if (open && !signal.aborted)
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
					);
			};
			try {
				const result = await runCopilotTurn(actor, input, {
					signal,
					onEvent: send,
				});
				send({ type: "result", result });
			} catch (error) {
				send({ type: "error", message: failureMessage(error) });
			}
			if (open) controller.close();
		},
		cancel() {
			open = false;
			cancelled.abort();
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
