export const POOL_ACCESS = ["none", "read", "operate"] as const;
export type PoolAccess = (typeof POOL_ACCESS)[number];
export const POOL_ACCESS_LABEL: Record<PoolAccess, string> = {
	none: "关闭",
	read: "只读",
	operate: "可维护",
};
export function effectivePoolAccess(
	role: string | null | undefined,
	access: PoolAccess,
): PoolAccess {
	return isAdmin(role) ? "operate" : access;
}
export function poolAccessOf(value: unknown): PoolAccess {
	if (value === "none" || value === "read" || value === "operate") return value;
	throw new Error("无效的人才池权限");
}
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
export const NAME_MAX = 80;

export function usernameOf(raw: string): string | null {
	const username = raw.trim().toLowerCase();
	return /^[a-z0-9_.]{3,30}$/.test(username) ? username : null;
}

export const isAdmin = (role: string | null | undefined) =>
	role?.split(",").includes("admin") ?? false;

export function loginDestination(value: unknown): string {
	if (typeof value !== "string" || !value.startsWith("/")) return "/";
	try {
		const decoded = decodeURIComponent(value);
		if (
			decoded.startsWith("//") ||
			[...decoded].some((char) => char === "\\" || char < " ")
		)
			return "/";
		const url = new URL(value, "https://local.invalid");
		if (url.origin !== "https://local.invalid") return "/";
		if (/^\/(login|api)(\/|$)/.test(decodeURIComponent(url.pathname)))
			return "/";
		return `${url.pathname}${url.search}${url.hash}`;
	} catch {
		return "/";
	}
}
