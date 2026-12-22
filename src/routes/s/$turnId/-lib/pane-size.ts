import { useStoredWidth } from "../../../-lib/stored";

export const PANE_WIDTH = {
	detail: { fallback: 480, max: 1280, min: 420 },
	thread: { fallback: 400, max: 560, min: 400 },
} as const;

/** 侧栏拖过的宽度：人员详情和对话各记各的。 */
export function usePaneSize(view: keyof typeof PANE_WIDTH) {
	const bounds = PANE_WIDTH[view];
	const [width, onChange] = useStoredWidth(`panel-width:${view}`, bounds);
	return { ...bounds, width, onChange };
}
