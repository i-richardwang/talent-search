import "@tanstack/react-start/server-only";
import { authenticateApiToken } from "#/platform/auth/api-tokens";
import { bearerOf, challenge } from "#/platform/http/bearer";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { actorInfo, workspaceMcp } from "./workspace-mcp";

const REALM = "talent-search-workspace";

export async function handleWorkspaceMcp(request: Request): Promise<Response> {
	if (!moduleEnabled("mcp")) return new Response(null, { status: 404 });
	const foreign = rejectForeignOrigin(request);
	if (foreign) return foreign;
	const token = bearerOf(request);
	const actor = token ? await authenticateApiToken(token) : null;
	if (!token || !actor)
		return challenge(
			new Response("访问令牌无效、已过期或已撤销", { status: 401 }),
			REALM,
		);
	return workspaceMcp.fetch(request, { authInfo: actorInfo(actor, token) });
}
