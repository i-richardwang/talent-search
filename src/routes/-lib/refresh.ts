import type { AnyRouter } from "@tanstack/react-router";

/** 重取一条列表路由和它打开着的详情：在列表里改了人，旁边的档案也要跟着变。 */
export function refreshSection(router: AnyRouter, routeId: string) {
	return router.invalidate({
		filter: (match) =>
			match.routeId === routeId || match.routeId.startsWith(`${routeId}/`),
		// 等页面应用重读结果，避免旧数据仍在展示时就返回。
		sync: true,
	});
}
