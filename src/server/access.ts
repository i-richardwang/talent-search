import "@tanstack/react-start/server-only";
import {
	type Abilities,
	type Ability,
	abilitiesOf,
	isAdmin,
	type PoolAccess,
	poolAccessOf,
	type TokenScope,
	tokenAbilitiesOf,
} from "#/lib/auth";
import { getAuth } from "./auth";

export type ActorAuth =
	| { kind: "session" }
	| { kind: "token"; tokenId: string; prefix: string; scope: TokenScope };

/** 浏览器会话与个人访问令牌的统一身份；abilities 已与令牌范围取交集。 */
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
): Actor {
	const abilities = abilitiesOf({
		role: account.role,
		poolAccess: account.poolAccess,
	});
	return {
		id: account.id,
		name: account.name,
		username: account.username,
		admin: isAdmin(account.role),
		abilities:
			auth.kind === "token"
				? tokenAbilitiesOf(abilities, auth.scope)
				: abilities,
		canWrite: auth.kind === "session" || auth.scope === "operate",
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
export const DENIED_REASON: Record<Ability, string> = {
	"pool:read": "需要外部人才库查看权限",
	"pool:operate": "需要外部人才库维护权限",
	"list:collaborate": "只读账号无法修改共享清单成员",
	"export:run": "没有导出权限",
	"term:review": ADMIN_REQUIRED,
	"task:manage": ADMIN_REQUIRED,
	"audit:read": ADMIN_REQUIRED,
	"account:manage": ADMIN_REQUIRED,
};

export async function requireViewer(headers: Headers, ability?: Ability) {
	const user = await viewer(headers);
	if (!user) throw new Response("请先登录", { status: 401 });
	if (ability && !user.abilities[ability])
		throw new Response(DENIED_REASON[ability], { status: 403 });
	return user;
}
