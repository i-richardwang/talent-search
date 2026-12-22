import "@tanstack/react-start/server-only";
import { bearerMatches } from "#/platform/http/bearer";
import { rejectForeignOrigin } from "#/platform/http/origin-guard";

const NO_STORE = "no-store";

/** 语料接口的回应一律不进任何缓存：里面是经历原文、判定题目或回执。 */
export function sealed(value: unknown, status = 200): Response {
	return Response.json(value, {
		status,
		headers: { "Cache-Control": NO_STORE },
	});
}

export function unstored(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", NO_STORE);
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

/**
 * 四个语料入口（HTTP 与 MCP 的解析、整理）共用的门：没开放时装作不存在，
 * 再拒绝 Host 不符或跨源的请求，最后核对凭据。
 */
export function rejectCorpusCaller(
	request: Request,
	token: string | undefined,
): Response | undefined {
	if (!token) return sealed({ error: "not found" }, 404);
	const foreign = rejectForeignOrigin(request);
	if (foreign) return unstored(foreign);
	if (!bearerMatches(request, token))
		return sealed({ error: "unauthorized" }, 401);
}
