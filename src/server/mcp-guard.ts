import "@tanstack/react-start/server-only";
import { hostHeaderValidationResponse } from "@modelcontextprotocol/server";

/** MCP 入口只认固定访问地址：Host 不符（防 DNS 重绑定）或跨源浏览器请求一律拒绝。 */
export function rejectForeignOrigin(request: Request): Response | null {
	const base = process.env.BETTER_AUTH_URL;
	if (!base) throw new Error("BETTER_AUTH_URL 未配置");
	const origin = new URL(base);
	const badHost = hostHeaderValidationResponse(request, [origin.hostname]);
	if (badHost) return badHost;
	const from = request.headers.get("origin");
	if (from !== null && from !== origin.origin)
		return new Response(null, { status: 403 });
	return null;
}

export function challenge(response: Response, realm: string) {
	response.headers.set("WWW-Authenticate", `Bearer realm="${realm}"`);
	return response;
}
