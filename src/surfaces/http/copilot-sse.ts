import "@tanstack/react-start/server-only";
import { resumeConversation } from "#/agents/workspace/copilot";
import {
	isCopilotRunActive,
	startCopilotRun,
	stopCopilotRun,
	subscribeCopilotRun,
} from "#/agents/workspace/runs";
import { failureMessage } from "#/capabilities/errors";
import {
	CopilotConflict,
	createCopilotSession,
	loadCopilotSession,
} from "#/capabilities/workspace/sessions";
import {
	type CopilotSessionSummary,
	type CopilotStreamEvent,
	copilotSessionId,
	copilotSessionSummary,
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
	if (request.method === "GET" || request.method === "DELETE") {
		const id = copilotSessionId.safeParse(
			new URL(request.url).searchParams.get("sessionId"),
		);
		if (!id.success) return new Response("请选择对话", { status: 400 });
		const detail = await loadCopilotSession(actor, id.data, isCopilotRunActive);
		if (!detail) return new Response("找不到这段对话", { status: 404 });
		if (request.method === "DELETE")
			return Response.json({ stopped: await stopCopilotRun(actor, id.data) });
		return eventStream(actor, id.data, request.signal);
	}
	const body = await readBody(request, COPILOT_BODY_BYTES);
	if (body === null) return new Response("内容太长", { status: 413 });
	const input = copilotTurnInput.safeParse(parseJson(body));
	if (!input.success) return new Response("请求内容不正确", { status: 400 });
	const { sessionId, messages, searchRootId } = input.data;
	const text = messages.at(-1)?.text;
	if (!text) return new Response("请输入消息", { status: 400 });
	try {
		const existing = sessionId
			? await loadCopilotSession(actor, sessionId, isCopilotRunActive)
			: null;
		if (sessionId && !existing)
			return new Response("找不到这段对话", { status: 404 });
		const session =
			existing ??
			(await createCopilotSession(actor, { title: text, searchRootId }));
		// 对话历史只认库里存的：请求里只取最新一句话，带来的其他消息一概不用。
		input.data.messages = resumeConversation(existing?.messages ?? [], text);
		await startCopilotRun(actor, session, input.data, text);
		return eventStream(actor, session.id, request.signal, {
			...copilotSessionSummary.parse(session),
			running: true,
		});
	} catch (error) {
		return new Response(failureMessage(error), {
			status: error instanceof CopilotConflict ? 409 : 400,
		});
	}
}

function eventStream(
	actor: Actor,
	id: string,
	signal: AbortSignal,
	created?: CopilotSessionSummary,
) {
	const encoder = new TextEncoder();
	let detach = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let off: (() => void) | null = null;
			let closed = false;
			const close = () => {
				if (closed) return;
				closed = true;
				detach();
				controller.close();
			};
			detach = () => {
				signal.removeEventListener("abort", close);
				off?.();
				off = null;
			};
			const send = (event: CopilotStreamEvent) => {
				if (closed) return;
				controller.enqueue(
					encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
				);
				if (event.type === "result" || event.type === "error") close();
			};
			if (signal.aborted) return close();
			signal.addEventListener("abort", close, { once: true });
			if (created) send({ type: "session", session: created });
			off = subscribeCopilotRun(actor, id, send);
			if (!off) close();
		},
		cancel() {
			detach();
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
