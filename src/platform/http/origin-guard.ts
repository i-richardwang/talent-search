import "@tanstack/react-start/server-only";
import { authOrigin } from "#/platform/auth/auth-settings";

/**
 * 带登录态或令牌的接口只认固定访问地址：Host 不符（防 DNS 重绑定）或跨源浏览器请求一律拒绝。
 * 不带 Origin 的是非浏览器客户端，放行后仍要过各自的认证。
 */
export function rejectForeignOrigin(request: Request): Response | null {
	const origin = authOrigin();
	const host = request.headers.get("host");
	const parsed =
		host && !/[/?#@\s\\]|\p{Cc}|:$/u.test(host)
			? URL.parse(`http://${host}`)
			: null;
	if (
		!parsed ||
		parsed.username ||
		parsed.password ||
		parsed.search ||
		parsed.hash ||
		parsed.pathname !== "/" ||
		parsed.hostname !== origin.hostname
	)
		return new Response(null, { status: 403 });
	const from = request.headers.get("origin");
	if (from !== null && from !== origin.origin)
		return new Response(null, { status: 403 });
	return null;
}
