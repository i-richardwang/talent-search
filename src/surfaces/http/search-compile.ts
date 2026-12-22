import "@tanstack/react-start/server-only";
import { followCompile, stopCompile } from "#/agents/search/runner";
import { turnIdSchema } from "#/capabilities/search/turns";
import { afterSeqOf } from "#/kernel/run";
import { type Actor, requireViewer } from "#/platform/auth/access";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";
import { runEventStream } from "./run-sse";

/** GET 订阅本人一轮搜索的理解进度（afterSeq 续读），DELETE 停止这次理解。 */
export async function handleSearchCompile(request: Request): Promise<Response> {
	const foreign = rejectForeignOrigin(request);
	if (foreign) return foreign;
	let actor: Actor;
	try {
		actor = await requireViewer(request.headers);
	} catch (error) {
		if (error instanceof Response) return error;
		throw error;
	}
	const params = new URL(request.url).searchParams;
	const turnId = turnIdSchema.safeParse(params.get("turnId"));
	if (!turnId.success) return new Response(null, { status: 400 });
	const follow = await followCompile(actor.id, turnId.data);
	if (!follow) return new Response(null, { status: 404 });
	if (request.method === "DELETE")
		return Response.json({
			stopped: await stopCompile(actor.id, turnId.data),
		});
	const afterSeq = afterSeqOf(params.get("afterSeq"));
	return runEventStream(request, (send, signal) =>
		follow(afterSeq, send, signal),
	);
}
