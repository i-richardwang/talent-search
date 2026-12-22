import "@tanstack/react-start/server-only";
import { createHash, timingSafeEqual } from "node:crypto";

export function bearerOf(request: Request): string | null {
	const header = request.headers.get("authorization");
	return header?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;
}

/** 两边先各取摘要再做定长比较：耗时不随相同前缀的长度变化，也不泄露令牌长度。 */
export function bearerMatches(
	request: Request,
	token: string | undefined,
): boolean {
	const given = bearerOf(request);
	if (!token || !given) return false;
	const hash = (value: string) => createHash("sha256").update(value).digest();
	return timingSafeEqual(hash(given), hash(token));
}

export function challenge(response: Response, realm: string) {
	response.headers.set("WWW-Authenticate", `Bearer realm="${realm}"`);
	return response;
}
