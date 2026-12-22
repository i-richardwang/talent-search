import type { AnyRouter } from "@tanstack/react-router";

/** 重取一条列表路由和它打开着的详情：在列表里改了人，旁边的档案也要跟着变。 */
export function refreshSection(router: AnyRouter, routeId: string) {
	return router.invalidate({
		filter: (match) =>
			match.routeId === routeId || match.routeId.startsWith(`${routeId}/`),
	});
}

/** 只重取这一条路由。同一地址重取时下级路由默认也会重跑，不该跟着重取的须自己声明 shouldReload。 */
export function refreshRoute(router: AnyRouter, routeId: string) {
	return router.invalidate({ filter: (match) => match.routeId === routeId });
}
