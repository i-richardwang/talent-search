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
export const ABILITIES = [
	"pool:read",
	"pool:operate",
	"pool:manage",
	"list:collaborate",
	"export:run",
	"term:review",
	"task:manage",
	"audit:read",
	"account:manage",
] as const;
export type Ability = (typeof ABILITIES)[number];
export type Abilities = Record<Ability, boolean>;

export function abilitiesOf(
	account: { role: string | null | undefined; poolAccess: PoolAccess } | null,
): Abilities {
	const admin = isAdmin(account?.role);
	const access = account?.poolAccess ?? "none";
	return {
		"pool:read": admin || access !== "none",
		"pool:operate": admin || access === "operate",
		"pool:manage": admin,
		"list:collaborate": account !== null && (admin || access !== "read"),
		"export:run": account !== null,
		"term:review": admin,
		"task:manage": admin,
		"audit:read": admin,
		"account:manage": admin,
	};
}

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
export const NAME_MAX = 80;

export function usernameOf(raw: string): string | null {
	const username = raw.trim().toLowerCase();
	return /^[a-z0-9_.]{3,30}$/.test(username) ? username : null;
}

export const isAdmin = (role: string | null | undefined) => role === "admin";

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
