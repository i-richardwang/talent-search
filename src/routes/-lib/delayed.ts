import { useEffect, useState } from "react";

export const SKELETON_DELAY = 200;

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
