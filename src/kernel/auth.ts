import { z } from "zod";
import { DomainError } from "./errors";
import type { ModuleId, ModuleSet } from "./modules";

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
	throw new DomainError("无效的外部人才库权限");
}
export const ABILITIES = [
	"pool:read",
	"pool:followups:read",
	"pool:operate",
	"list:read",
	"list:write",
	"list:collaborate",
	"copilot:use",
	"token:manage",
	"term:review",
	"task:manage",
	"audit:read",
	"account:manage",
] as const;
export type Ability = (typeof ABILITIES)[number];
export type Abilities = Record<Ability, boolean>;

export const ABILITY_OWNER: Record<Ability, ModuleId | "core"> = {
	"pool:read": "pool",
	"pool:followups:read": "pool",
	"pool:operate": "pool",
	"list:read": "sourcing",
	"list:write": "sourcing",
	"list:collaborate": "sourcing",
	"copilot:use": "copilot",
	"token:manage": "mcp",
	"term:review": "core",
	"task:manage": "core",
	"audit:read": "core",
	"account:manage": "core",
};

export const WRITE_ABILITIES = ["list:write", "pool:operate"] as const;

export function canWriteWorkspace(abilities: Abilities): boolean {
	return WRITE_ABILITIES.some((ability) => abilities[ability]);
}

function abilitiesWhere(granted: (ability: Ability) => boolean): Abilities {
	return Object.fromEntries(
		ABILITIES.map((ability) => [ability, granted(ability)]),
	) as Abilities;
}

/** 部署上限：能力归属的模块未启用时，任何账号与通道都拿不到。 */
export function deploymentAbilitiesOf(modules: ModuleSet): Abilities {
	return abilitiesWhere((ability) => {
		const owner = ABILITY_OWNER[ability];
		return owner === "core" || modules[owner];
	});
}

/** 账号能力与部署上限取交集，管理员也不越过部署上限。 */
export function abilitiesOf(
	account: { role: string | null | undefined; poolAccess: PoolAccess } | null,
	modules: ModuleSet,
): Abilities {
	const signedIn = account !== null;
	const admin = isAdmin(account?.role);
	// 外部人才库关闭时，账号的只读档不限制共享清单协作。
	const poolAccess = modules.pool ? (account?.poolAccess ?? "none") : "none";
	const canOperatePool = admin || poolAccess === "operate";
	const ceiling = deploymentAbilitiesOf(modules);
	const granted: Abilities = {
		"pool:read": admin || poolAccess !== "none",
		// 「我的跟进」只有能维护外部人才库的账号才有；单列出来，只读令牌才能看队列而不带任何写能力。
		"pool:followups:read": canOperatePool,
		"pool:operate": canOperatePool,
		"list:read": signedIn,
		"list:write": signedIn,
		"list:collaborate": signedIn && (admin || poolAccess !== "read"),
		"copilot:use": false,
		"token:manage": signedIn,
		"term:review": admin,
		"task:manage": admin,
		"audit:read": admin,
		"account:manage": admin,
	};
	const effective = abilitiesWhere(
		(ability) => granted[ability] && ceiling[ability],
	);
	return {
		...effective,
		"copilot:use": ceiling["copilot:use"] && canWriteWorkspace(effective),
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

/** 外部令牌能力上限：管理页、AI 助手与令牌管理一律不授予，只读令牌不含任何写能力。 */
const TOKEN_CEILING: Record<TokenScope, readonly Ability[]> = {
	read: ["pool:read", "pool:followups:read", "list:read"],
	operate: [
		"pool:read",
		"pool:followups:read",
		"pool:operate",
		"list:read",
		"list:write",
		"list:collaborate",
	],
};

/** 账号有效能力 ∩ 令牌档位上限（account 已包含部署上限）。 */
export function tokenAbilitiesOf(
	account: Abilities,
	scope: TokenScope,
): Abilities {
	const channel = new Set(TOKEN_CEILING[scope]);
	return abilitiesWhere((ability) => account[ability] && channel.has(ability));
}

export type AccountRow = {
	poolAccess: PoolAccess;
	username: string;
	name: string;
	admin: boolean;
	disabled: boolean;
	orgs: string[];
	people: number;
};

export type PasswordRefusal = "wrong" | "length";

export type TokenStatus = "active" | "expired" | "revoked";

export type TokenSummary = {
	id: string;
	name: string;
	prefix: string;
	scope: TokenScope;
	status: TokenStatus;
	expiresAt: string | null;
	lastUsedAt: string | null;
	createdAt: string;
};
