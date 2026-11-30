import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { localDate } from "#/lib/format";

/** 首屏可能由另一时区的服务器渲染，水合后用浏览器的日期刷新；跨过本地午夜也刷新。 */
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
