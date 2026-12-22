import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { currentUser, loadDeployment } from "#/surfaces/rpc/auth-functions";

/** 第一次取到后一直复用；取失败或取到空时不记，下次再取。 */
export function remembered<T>(load: () => Promise<T>) {
	let kept: Promise<T> | undefined;
	return {
		get(): Promise<T> {
			if (kept) return kept;
			const loading = load().then(
				(value) => {
					if (value == null && kept === loading) kept = undefined;
					return value;
				},
				(error: unknown) => {
					if (kept === loading) kept = undefined;
					throw error;
				},
			);
			kept = loading;
			return loading;
		},
		clear() {
			kept = undefined;
		},
	};
}

const inBrowser = typeof document !== "undefined";

// 装配随部署固定不变；账号只决定界面怎么裁剪，每个请求的权限仍由服务端核对。
const deployment = remembered(() => loadDeployment());
const user = remembered(() => currentUser());

// 服务端进程由所有人共用，只有浏览器里能记。
export const fetchDeployment = () =>
	inBrowser ? deployment.get() : loadDeployment();

export const fetchCurrentUser = () => (inBrowser ? user.get() : currentUser());

/** 登录、退出、改密码或改了账号权限之后调用，下次导航重新读取当前账号。 */
export const clearCurrentUserCache = () => user.clear();

// 离开这段时间里可能在别的标签页换了账号，或登录已经过期：切回来后重新确认。
if (inBrowser)
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible") clearCurrentUserCache();
	});

/** 页面取数失败时用：登录已失效就回到登录页，而不是停在错误页上。 */
export function useSignedInCheck() {
	const router = useRouter();
	useEffect(() => {
		clearCurrentUserCache();
		fetchCurrentUser()
			.then((found) => {
				if (!found) void router.invalidate();
			})
			.catch(() => {});
	}, [router]);
}
