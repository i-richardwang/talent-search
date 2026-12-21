import "@tanstack/react-start/server-only";
import { z } from "zod";
import { verifyPlan } from "#/agents/search/verify";
import { sanitizeFilters } from "#/capabilities/search/params";
import { turnIdSchema } from "#/capabilities/search/turns";
import {
	loadVerificationPlan,
	VERIFY_PEOPLE_MAX,
} from "#/capabilities/search/verify";
import type { VerifyStreamEvent } from "#/kernel/search/verification";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/mcp-guard";
import { readBody } from "#/platform/http/request-body";
import { enabledModules } from "#/platform/runtime/deployment";

const input = z.object({
	turnId: turnIdSchema,
	personIds: z
		.array(z.string().trim().min(1).max(256))
		.min(1)
		.max(VERIFY_PEOPLE_MAX),
	filters: z.unknown().optional(),
	force: z.boolean().optional(),
});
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
	const plan = await loadVerificationPlan(
		actor.id,
		data.turnId,
		data.personIds,
		sanitizeFilters(data.filters, enabledModules()),
		{ force: data.force },
	);
	if (!plan) return new Response(null, { status: 404 });
	if (!plan.ready) return new Response(null, { status: 409 });
	const stop = new AbortController();
	const encoder = new TextEncoder();
	let closed = false;
	let detach = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const close = () => {
				if (closed) return;
				closed = true;
				detach();
				stop.abort();
				controller.close();
			};
			const send = (event: VerifyStreamEvent) => {
				if (!closed)
					controller.enqueue(
						encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
					);
			};
			detach = () => request.signal.removeEventListener("abort", close);
			if (request.signal.aborted) return close();
			request.signal.addEventListener("abort", close, { once: true });
			void verifyPlan(plan, {
				signal: stop.signal,
				onPerson: (person) => send({ type: "person", ...person }),
			})
				.then(
					(counts) => send({ type: "done", ...counts }),
					() => {
						if (!closed) controller.error(new Error("核验中断"));
						closed = true;
						detach();
						stop.abort();
					},
				)
				.finally(close);
		},
		cancel() {
			closed = true;
			detach();
			stop.abort();
		},
	});
	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-store",
			"X-Accel-Buffering": "no",
		},
	});
}
