import "@tanstack/react-start/server-only";
import { type Ability, abilitiesOf, isAdmin, poolAccessOf } from "#/lib/auth";
import { getAuth } from "./auth";

export async function viewer(headers: Headers) {
	const session = await getAuth().api.getSession({ headers });
	if (!session) return null;
	const { user } = session;
	// Better Auth 插件将 username 声明为可选，数据库约束非空，此处收窄类型
	if (!user.username) return null;
	if (user.banned && (!user.banExpires || user.banExpires > new Date()))
		return null;
	const poolAccess = poolAccessOf(user.externalPoolAccess);
	return {
		id: user.id,
		name: user.name,
		username: user.username,
		admin: isAdmin(user.role),
		abilities: abilitiesOf({ role: user.role, poolAccess }),
	};
}

const ADMIN_REQUIRED = "仅管理员可以操作";
const deniedReason: Record<Ability, string> = {
	"pool:read": "需要人才池查看权限",
	"pool:operate": "需要人才池维护权限",
	"pool:manage": ADMIN_REQUIRED,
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
		throw new Response(deniedReason[ability], { status: 403 });
	return user;
}
