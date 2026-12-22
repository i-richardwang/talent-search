import "@tanstack/react-start/server-only";
import { z } from "zod";
import { verifyPlan } from "#/agents/search/verify";
import { turnIdSchema } from "#/capabilities/search/turns";
import {
	loadVerificationPlan,
	VERIFY_PEOPLE_MAX,
} from "#/capabilities/search/verify";
import { sanitizeFilters } from "#/kernel/search/params";
import type { VerifyStreamEvent } from "#/kernel/search/verification";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";
import { readBody } from "#/platform/http/request-body";
import { enabledModules } from "#/platform/runtime/deployment";
import { eventStream } from "./event-stream";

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
	return eventStream(request, async (send, signal) => {
		const emit = (event: VerifyStreamEvent) => send(event);
		const counts = await verifyPlan(plan, {
			signal,
			onPerson: (person) => emit({ type: "person", ...person }),
		});
		emit({ type: "done", ...counts });
	});
}
