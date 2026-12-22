import { useBlocker } from "@tanstack/react-router";

/**
 * 有没存好的内容时拦住离开页面。confirm 问用户要不要放弃，答应了才放行；
 * 不给 confirm 表示正在提交，提交完之前一律不放行。
 */
export function useUnsavedBlocker(
	active: boolean,
	confirm?: () => Promise<boolean>,
) {
	useBlocker({
		disabled: !active,
		enableBeforeUnload: active,
		shouldBlockFn: async () => active && !(await confirm?.()),
	});
}
