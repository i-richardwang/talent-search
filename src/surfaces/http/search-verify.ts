import "@tanstack/react-start/server-only";
import { z } from "zod";
import { verifyPlan } from "#/agents/search/verify";
import { turnIdSchema } from "#/capabilities/search/turns";
import { loadVerificationPlan } from "#/capabilities/search/verify";
import { sanitizeFilters } from "#/kernel/search/params";
import {
	VERIFY_PEOPLE_MAX,
	type VerifyStreamEvent,
} from "#/kernel/search/verification";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";
import { readBody } from "#/platform/http/request-body";
import { enabledModules } from "#/platform/runtime/deployment";
import { eventStream } from "./event-stream";

const scope = { turnId: turnIdSchema, filters: z.unknown().optional() };
const input = z.discriminatedUnion("mode", [
	z.object({ ...scope, mode: z.literal("frontier") }),
	z.object({ ...scope, mode: z.literal("more") }),
	z.object({
		...scope,
		mode: z.literal("people"),
		personIds: z
			.array(z.string().trim().min(1).max(256))
			.min(1)
			.max(VERIFY_PEOPLE_MAX),
		force: z.boolean().optional(),
	}),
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
		data = input.parse({ mode: "frontier", ...JSON.parse(body) });
	} catch {
		return new Response(null, { status: 400 });
	}
	const plan = await loadVerificationPlan(
		actor.id,
		data.turnId,
		data,
		sanitizeFilters(data.filters, enabledModules()),
	);
	if (!plan) return new Response(null, { status: 404 });
	if (!plan.ready) return new Response(null, { status: 409 });
	return eventStream(request, async (send, signal) => {
		const emit = (event: VerifyStreamEvent) => send(event);
		const counts = await verifyPlan(plan, {
			signal,
			onProgress: (progress) => emit({ type: "progress", ...progress }),
		});
		emit({ type: "done", ...counts });
	});
}
