import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { localDate } from "#/kernel/format";

/** 首屏可能由不同时区服务端渲染，水合后按浏览器本地日期校准，并在跨本地午夜时刷新。 */
export function useLocalDay(loaded: string | undefined, routeId: string) {
	const router = useRouter();
	useEffect(() => {
		if (!loaded) return;
		const refresh = () => {
			void router.invalidate({ filter: (match) => match.routeId === routeId });
		};
		const now = new Date();
		if (loaded !== localDate(now)) {
			refresh();
			return;
		}
		const midnight = new Date(now);
		midnight.setHours(24, 0, 0, 0);
		const timer = setTimeout(refresh, midnight.getTime() - now.getTime());
		return () => clearTimeout(timer);
	}, [loaded, router, routeId]);
}
