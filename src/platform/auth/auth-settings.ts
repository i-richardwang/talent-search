import "@tanstack/react-start/server-only";

type Env = NodeJS.ProcessEnv;

const SECRET_MIN = 32;

/** 不连数据库也能校验，部署体检与服务启动共用同一套规则。 */
export function authSecret(env: Env = process.env): string {
	const secret = env.BETTER_AUTH_SECRET;
	if (!secret || secret.length < SECRET_MIN)
		throw new Error(`BETTER_AUTH_SECRET 必须配置且至少 ${SECRET_MIN} 个字符`);
	return secret;
}

export function authOrigin(env: Env = process.env): URL {
	const value = env.BETTER_AUTH_URL;
	if (!value) throw new Error("BETTER_AUTH_URL 未配置");
	const url = URL.parse(value);
	if (url?.protocol !== "https:" && url?.protocol !== "http:")
		throw new Error("BETTER_AUTH_URL 必须是 http 或 https 地址");
	if (
		url.pathname !== "/" ||
		url.search ||
		url.hash ||
		url.username ||
		url.password
	)
		throw new Error("BETTER_AUTH_URL 必须是应用的完整来源地址，不含路径");
	return url;
}
