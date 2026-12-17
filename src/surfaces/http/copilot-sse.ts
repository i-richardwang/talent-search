import "@tanstack/react-start/server-only";
import { resumeConversation, runCopilotTurn } from "#/agents/workspace/copilot";
import { failureMessage } from "#/capabilities/errors";
import {
	appendCopilotMessage,
	createCopilotSession,
	loadCopilotSession,
} from "#/capabilities/workspace/sessions";
import type {
	CopilotActivity,
	CopilotSearch,
	CopilotSessionSummary,
	CopilotTurnResult,
} from "#/kernel/workspace-ops";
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
	const { sessionId, messages, searchRootId } = input.data;
	const text = messages.at(-1)?.text;
	if (!text) return new Response("请输入消息", { status: 400 });
	try {
		const existing = sessionId
			? await loadCopilotSession(actor, sessionId)
			: null;
		if (sessionId && !existing)
			return new Response("找不到这段对话", { status: 404 });
		const session =
			existing ??
			(await createCopilotSession(actor, { title: text, searchRootId }));
		if (existing)
			input.data.messages = resumeConversation(existing.messages, text);
		await appendCopilotMessage(actor, session.id, {
			role: "user",
			text,
			searchRootId,
		});
		return eventStream(actor, input.data, request.signal, session);
	} catch (error) {
		return new Response(failureMessage(error), { status: 400 });
	}
}

function eventStream(
	actor: Actor,
	input: CopilotTurnInput,
	disconnected: AbortSignal,
	session: CopilotSessionSummary,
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
			if (!input.sessionId) send({ type: "session", session });
			const steps = new Map<string, CopilotActivity>();
			const searches: CopilotSearch[] = [];
			let text = "";
			let result: CopilotTurnResult | undefined;
			let failure: string | undefined;
			try {
				result = await runCopilotTurn(actor, input, {
					signal,
					activities: steps,
					onEvent(event) {
						switch (event.type) {
							case "search":
								searches.push(event.search);
								break;
							case "text":
								text += event.text;
								break;
							case "text-reset":
								text = "";
								break;
						}
						send(event);
					},
				});
			} catch (error) {
				failure = signal.aborted ? "已停止" : failureMessage(error);
			}
			const activities = [...steps.values()].map(
				(a): CopilotActivity =>
					a.state === "running" ? { ...a, state: "failed" } : a,
			);
			try {
				const messageId = await appendCopilotMessage(actor, session.id, {
					role: "assistant",
					text:
						result?.reply ?? [text.trim(), failure].filter(Boolean).join("\n"),
					activities,
					proposal: result?.proposal ?? null,
					searches: result?.searches ?? searches,
				});
				if (result) send({ type: "result", result, messageId, activities });
				else if (failure) send({ type: "error", message: failure });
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
