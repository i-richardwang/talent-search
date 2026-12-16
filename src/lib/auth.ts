import { z } from "zod";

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
	throw new Error("无效的外部人才库权限");
}
export const ABILITIES = [
	"pool:read",
	"pool:operate",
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

export const TOKEN_SCOPES = ["read", "operate"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
export const TOKEN_SCOPE_LABEL: Record<TokenScope, string> = {
	read: "仅查看",
	operate: "查看与维护",
};
export const TOKEN_NAME_MAX = 60;
export const TOKEN_ACTIVE_MAX = 10;
export const TOKEN_LIFETIMES = [30, 90, 365] as const;
export type TokenLifetime = (typeof TOKEN_LIFETIMES)[number];

export const tokenRequest = z.object({
	name: z.string().trim().min(1).max(TOKEN_NAME_MAX),
	scope: z.enum(TOKEN_SCOPES),
	expiresInDays: z.literal(TOKEN_LIFETIMES).nullable(),
});
export type TokenRequest = z.infer<typeof tokenRequest>;

/**
 * 外部令牌能力上限：管理页能力一律不授予，只读令牌另去掉共享清单协作。
 * 只读令牌保留 pool:operate 仅为查看「我的跟进」队列，写入统一由 Actor.canWrite 把关。
 */
const TOKEN_CEILING: Record<TokenScope, readonly Ability[]> = {
	read: ["pool:read", "pool:operate"],
	operate: ["pool:read", "pool:operate", "list:collaborate"],
};

export function tokenAbilitiesOf(
	account: Abilities,
	scope: TokenScope,
): Abilities {
	const ceiling = new Set(TOKEN_CEILING[scope]);
	return Object.fromEntries(
		ABILITIES.map((ability) => [
			ability,
			account[ability] && ceiling.has(ability),
		]),
	) as Abilities;
}
