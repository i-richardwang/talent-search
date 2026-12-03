import { useEffect, useState } from "react";
import { elapsed } from "#/lib/format";

/** 等过这么久才写出已等的时长：更短的等待里数字刚出现就消失，只是一闪。 */
export const ELAPSED_SHOW_AFTER_MS = 2100;

/** 毫秒数四舍五入到秒，写法和任务页的用时一样（`elapsed`）。 */
export function lasting(ms: number) {
	return elapsed(Math.round(ms / 1000));
}

/**
 * 从 `since` 起过了多少毫秒，每秒更新一次。`since` 为 null 是不知道这件事从哪一刻
 * 开始，从调用处第一次画出来时算起。
 */
export function useElapsed(since: number | null) {
	const [shown] = useState(Date.now);
	const start = since ?? shown;
	const [passed, setPassed] = useState(0);
	useEffect(() => {
		const tick = () => setPassed(Date.now() - start);
		tick();
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [start]);
	return passed;
}
