import "@tanstack/react-start/server-only";
import { resumeConversation } from "#/agents/workspace/copilot";
import {
	followCopilotRun,
	startCopilotRun,
	stopCopilotRun,
} from "#/agents/workspace/runs";
import { failureMessage } from "#/capabilities/errors";
import {
	CopilotBusy,
	CopilotConflict,
	hasCopilotSession,
	loadCopilotSession,
} from "#/capabilities/workspace/sessions";
import { DomainError } from "#/kernel/errors";
import { afterSeqOf } from "#/kernel/run";
import {
	type CopilotStreamEvent,
	copilotSessionId,
	copilotTurnInput,
} from "#/kernel/workspace-ops";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";
import { readBody } from "#/platform/http/request-body";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { runEventStream } from "./run-sse";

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
		const params = new URL(request.url).searchParams;
		const id = copilotSessionId.safeParse(params.get("sessionId"));
		if (!id.success) return new Response("请选择对话", { status: 400 });
		if (request.method === "DELETE") {
			if (!(await hasCopilotSession(actor, id.data)))
				return new Response("找不到这段对话", { status: 404 });
			return Response.json({ stopped: await stopCopilotRun(actor, id.data) });
		}
		const follow = await followCopilotRun(actor, id.data);
		if (!follow) return new Response("找不到这段对话", { status: 404 });
		const afterSeq = afterSeqOf(params.get("afterSeq"));
		return runEventStream(request, (send, signal) =>
			follow(afterSeq, send, signal),
		);
	}
	const body = await readBody(request, COPILOT_BODY_BYTES);
	if (body === null) return new Response("内容太长", { status: 413 });
	const input = copilotTurnInput.safeParse(parseJson(body));
	if (!input.success) return new Response("请求内容不正确", { status: 400 });
	const { sessionId, messages } = input.data;
	const text = messages.at(-1)?.text;
	if (!text) return new Response("请输入消息", { status: 400 });
	try {
		const existing = sessionId
			? await loadCopilotSession(actor, sessionId)
			: null;
		if (sessionId && !existing)
			return new Response("找不到这段对话", { status: 404 });
		// 对话历史只认库里存的：请求里只取最新一句话，带来的其他消息一概不用。
		input.data.messages = resumeConversation(existing?.messages ?? [], text);
		const { session, follow, userMessageId } = await startCopilotRun(
			actor,
			input.data,
			text,
		);
		return runEventStream(request, (send, signal) => follow(0, send, signal), {
			prelude: {
				type: "session",
				session,
				userMessageId,
			} satisfies CopilotStreamEvent,
		});
	} catch (error) {
		return new Response(failureMessage(error), {
			status:
				error instanceof CopilotConflict
					? 409
					: error instanceof CopilotBusy
						? 429
						: error instanceof DomainError
							? 400
							: 500,
		});
	}
}
