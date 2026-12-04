import { useSyncExternalStore } from "react";

/** 对应 Tailwind xl 断点：宽屏常驻右栏，窄屏改为弹层。 */
const WIDE = "(min-width: 80rem)";

// 惰性初始化并复用单份 MediaQueryList：SSR 无 window，且 getSnapshot 会频繁调用
let query: MediaQueryList | undefined;
function mql() {
	query ??= window.matchMedia(WIDE);
	return query;
}

function subscribe(onChange: () => void) {
	mql().addEventListener("change", onChange);
	return () => mql().removeEventListener("change", onChange);
}

/** 服务端默认 true 以保证水合一致，窄屏首帧由 max-xl:hidden 遮挡；宽窄容器须互斥挂载以免模态焦点陷阱生效。 */
export function useIsWide() {
	return useSyncExternalStore(
		subscribe,
		() => mql().matches,
		() => true,
	);
}
