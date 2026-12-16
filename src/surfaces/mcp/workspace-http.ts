import "@tanstack/react-start/server-only";
import { authenticateApiToken } from "#/platform/auth/api-tokens";
import { challenge, rejectForeignOrigin } from "#/platform/http/mcp-guard";
import { moduleEnabled } from "#/platform/runtime/deployment";
import { actorInfo, workspaceMcp } from "./workspace-mcp";

const REALM = "talent-search-workspace";

function bearerOf(request: Request): string | null {
	const header = request.headers.get("authorization");
	const match = header?.match(/^Bearer\s+(\S+)$/i);
	return match?.[1] ?? null;
}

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
