import "@tanstack/react-start/server-only";
import {
	ABILITY_OWNER,
	type Abilities,
	type Ability,
	abilitiesOf,
	canWriteWorkspace,
	isAdmin,
	type PoolAccess,
	poolAccessOf,
	type TokenScope,
	tokenAbilitiesOf,
} from "#/kernel/auth";
import { type ModuleSet, moduleClosedMessage } from "#/kernel/modules";
import { enabledModules } from "#/platform/runtime/deployment";
import { getAuth } from "./auth";

export type ActorAuth =
	| { kind: "session" }
	| { kind: "token"; tokenId: string; prefix: string; scope: TokenScope };

/** 浏览器会话与个人访问令牌的统一身份；abilities 已是部署、账号与通道三层的交集。 */
export type Actor = {
	id: string;
	name: string;
	username: string;
	admin: boolean;
	abilities: Abilities;
	canWrite: boolean;
	auth: ActorAuth;
};

export function actorOf(
	account: {
		id: string;
		name: string;
		username: string;
		role: string | null | undefined;
		poolAccess: PoolAccess;
	},
	auth: ActorAuth,
	modules: ModuleSet = enabledModules(),
): Actor {
	const abilities = abilitiesOf(
		{ role: account.role, poolAccess: account.poolAccess },
		modules,
	);
	const effective =
		auth.kind === "token" ? tokenAbilitiesOf(abilities, auth.scope) : abilities;
	return {
		id: account.id,
		name: account.name,
		username: account.username,
		admin: isAdmin(account.role),
		abilities: effective,
		canWrite:
			auth.kind === "session" ||
			(auth.scope === "operate" && canWriteWorkspace(effective)),
		auth,
	};
}

export async function viewer(headers: Headers): Promise<Actor | null> {
	const session = await getAuth().api.getSession({ headers });
	if (!session) return null;
	const { user } = session;
	// Better Auth 插件将 username 声明为可选，数据库约束非空，此处收窄类型
	if (!user.username) return null;
	if (user.banned && (!user.banExpires || user.banExpires > new Date()))
		return null;
	return actorOf(
		{
			id: user.id,
			name: user.name,
			username: user.username,
			role: user.role,
			poolAccess: poolAccessOf(user.externalPoolAccess),
		},
		{ kind: "session" },
	);
}

const ADMIN_REQUIRED = "仅管理员可以操作";
const DENIED_REASON: Record<Ability, string> = {
	"pool:read": "需要外部人才库查看权限",
	"pool:operate": "需要外部人才库维护权限",
	"list:read": "需要寻访清单查看权限",
	"list:write": "需要寻访清单编辑权限",
	"list:collaborate": "只读账号无法修改共享清单成员",
	"copilot:use": "需要AI 助手使用权限",
	"token:manage": "需要访问令牌管理权限",
	"term:review": ADMIN_REQUIRED,
	"task:manage": ADMIN_REQUIRED,
	"audit:read": ADMIN_REQUIRED,
	"account:manage": ADMIN_REQUIRED,
};

/** 区分模块未开放与账号权限不足，给出精确中文提示。 */
export function deniedReason(
	ability: Ability,
	modules: ModuleSet = enabledModules(),
): string {
	const owner = ABILITY_OWNER[ability];
	if (owner !== "core" && !modules[owner]) return moduleClosedMessage(owner);
	return DENIED_REASON[ability];
}

/** 传入多项能力时具备其一即可。 */
export async function requireViewer(headers: Headers, ...anyOf: Ability[]) {
	const user = await viewer(headers);
	if (!user) throw new Response("请先登录", { status: 401 });
	if (anyOf.length > 0 && !anyOf.some((ability) => user.abilities[ability])) {
		const reasons = [...new Set(anyOf.map((a) => deniedReason(a)))];
		throw new Response(reasons.join("，或"), { status: 403 });
	}
	return user;
}
