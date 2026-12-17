import "@tanstack/react-start/server-only";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { admin, username } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { PASSWORD_MAX, PASSWORD_MIN } from "#/kernel/auth";
import { db } from "#/platform/db";
import {
	authAccount,
	authSession,
	authUser,
	authVerification,
} from "#/platform/db/schema";
import { authOrigin, authSecret } from "./auth-settings";

function createAuth() {
	const secret = authSecret();
	const baseURL = authOrigin().origin;
	return betterAuth({
		appName: "人才搜索",
		baseURL,
		secret,
		advanced: { disableOriginCheck: false, disableCSRFCheck: false },
		database: drizzleAdapter(db, {
			provider: "pg",
			transaction: true,
			schema: {
				user: authUser,
				session: authSession,
				account: authAccount,
				verification: authVerification,
			},
		}),
		user: {
			additionalFields: {
				externalPoolAccess: {
					type: "string",
					input: false,
					required: true,
					defaultValue: "operate",
				},
			},
		},
		emailAndPassword: {
			enabled: true,
			disableSignUp: true,
			minPasswordLength: PASSWORD_MIN,
			maxPasswordLength: PASSWORD_MAX,
		},
		// 禁用 Cookie 缓存，确保会话撤销与角色变更在下次请求立即生效
		session: { cookieCache: { enabled: false } },
		rateLimit: { enabled: true },
		plugins: [
			admin(),
			username({ displayUsername: false, immutableUsername: true }),
			tanstackStartCookies(),
		],
	});
}

let instance: ReturnType<typeof createAuth> | undefined;

/** 构建、同步与解析不需要认证密钥；只有认证请求和账号管理才初始化。 */
export const getAuth = () => (instance ??= createAuth());

/** 仅向浏览器暴露登录、退出与会话查询端点，屏蔽 Better Auth 插件自带的管理路由。 */
export function handleAuth(request: Request): Promise<Response> | Response {
	const path = new URL(request.url).pathname.slice("/api/auth".length);
	const allowed =
		request.method === "GET"
			? path === "/get-session"
			: request.method === "POST" &&
				["/sign-in/username", "/sign-out"].includes(path);
	if (!allowed) return new Response(null, { status: 404 });
	return getAuth().handler(request);
}
