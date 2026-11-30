import { useEffect, useState } from "react";

/** 占位或等待态等过这么久才出现：更快回来的等待里旧画面原样留着，不闪一下中间态。 */
export const SKELETON_DELAY = 200;

/** 占位在持续等待满阈值后显示，等待结束时立即消失。 */
export function useDelayed(on: boolean): boolean {
	const [elapsed, setElapsed] = useState(false);
	useEffect(() => {
		setElapsed(false);
		if (!on) return;
		const timer = setTimeout(() => setElapsed(true), SKELETON_DELAY);
		return () => clearTimeout(timer);
	}, [on]);
	return on && elapsed;
}
