import "@tanstack/react-start/server-only";
import { z } from "zod";
import { openVerification } from "#/agents/search/verify";
import { turnIdSchema } from "#/capabilities/search/turns";
import { DomainError } from "#/kernel/errors";
import { sanitizeFilters } from "#/kernel/search/params";
import type { VerifyStreamEvent } from "#/kernel/search/verification";
import { queueHash, queuePosition } from "#/kernel/search/verification-queue";
import { profileConfigured } from "#/platform/ai/router";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";
import { readBody } from "#/platform/http/request-body";
import { enabledModules } from "#/platform/runtime/deployment";
import { eventStream } from "./event-stream";

const scope = { turnId: turnIdSchema, filters: z.unknown().optional() };
const more = z.strictObject({ ...scope, mode: z.literal("more") });
const input = z.union([
	z.strictObject({ ...scope, mode: z.literal("frontier") }),
	more,
	more.extend({ after: queuePosition, queueHash }),
]);

/** 不登记后台任务：读的一方一断开就停手，不再为没人看的名单调用模型。 */
export async function handleSearchVerify(request: Request) {
	const foreign = rejectForeignOrigin(request);
	if (foreign) return foreign;
	let actor: Actor;
	try {
		actor = await requireViewer(request.headers);
	} catch (error) {
		if (error instanceof Response) return error;
		throw error;
	}
	const body = await readBody(request, 32 * 1024);
	if (body === null) return new Response(null, { status: 413 });
	let data: z.infer<typeof input>;
	try {
		data = input.parse(JSON.parse(body));
	} catch {
		return new Response(null, { status: 400 });
	}
	if (!profileConfigured("assess"))
		return new Response("AI 服务还没有开通", { status: 503 });
	let opened: Awaited<ReturnType<typeof openVerification>>;
	const start = performance.now();
	try {
		opened = await openVerification(
			actor.id,
			data.turnId,
			data,
			sanitizeFilters(data.filters, enabledModules()),
		);
	} catch (error) {
		if (error instanceof DomainError)
			return new Response(error.message, { status: 422 });
		throw error;
	}
	if (!opened) return new Response(null, { status: 404 });
	if (!opened.ready) return new Response(null, { status: 409 });
	const planMs = Math.round(performance.now() - start);
	const { run } = opened;
	const response = eventStream(request, async (send, signal) => {
		const emit = (event: VerifyStreamEvent) => send(event);
		const counts = await run({
			signal,
			onProgress: (progress, window) =>
				emit({ type: "progress", ...progress, window }),
		});
		emit({ type: "done", ...counts });
	});
	response.headers.set("server-timing", `plan;dur=${planMs}`);
	return response;
}
