import { createFileRoute, redirect } from "@tanstack/react-router";
import { loginDestination } from "#/kernel/auth";
import { authClient } from "../-lib/auth-client";
import { titled } from "../-lib/page-title";
import { clearCurrentUserCache } from "../-lib/viewer";
import { LoginScreen } from "./-components/login-screen";

export const Route = createFileRoute("/login")({
	validateSearch: (search: Record<string, unknown>) => ({
		redirect: loginDestination(search.redirect),
	}),
	beforeLoad: ({ context, search }) => {
		if (context.user) throw redirect({ href: search.redirect });
	},
	head: titled("登录"),
	component: Login,
});

function Login() {
	const { redirect: destination } = Route.useSearch();
	return (
		<LoginScreen
			onSignIn={async (credentials) => {
				const { error } = await authClient.signIn.username(credentials);
				if (error) {
					if (error.status === 429)
						throw new Error("尝试次数过多，请稍后再登录");
					if (error.status >= 500)
						throw new Error("登录服务暂时不可用，请稍后重试");
					throw new Error(
						"用户名或密码不正确，或账号已停用，请重试或联系管理员",
					);
				}
				clearCurrentUserCache();
				// 使用整页跳转清空上一账号的客户端路由缓存，避免跨账号残留业务数据。
				window.location.replace(destination);
			}}
		/>
	);
}
