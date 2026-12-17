import { useEffect, useState } from "react";
import { elapsed } from "#/kernel/format";

export const ELAPSED_SHOW_AFTER_MS = 2100;

export function lasting(ms: number) {
	return elapsed(Math.round(ms / 1000));
}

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
