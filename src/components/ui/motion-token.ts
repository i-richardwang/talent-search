import type { Transition } from "motion/react";

type Easing = [number, number, number, number] | "linear";

const read = (token: string) =>
	typeof document === "undefined"
		? ""
		: getComputedStyle(document.documentElement).getPropertyValue(token).trim();

// CSS 令牌单位为 ms，motion 要求为 s。
function durationOf(token: string): number | undefined {
	const ms = Number.parseFloat(read(token));
	return Number.isFinite(ms) ? ms / 1000 : undefined;
}

function easeOf(token: string): Easing | undefined {
	const value = read(token);
	if (value === "linear") return "linear";
	const points = /^cubic-bezier\(([^)]+)\)$/
		.exec(value)?.[1]
		?.split(",")
		.map(Number);
	return points?.length === 4 && points.every(Number.isFinite)
		? (points as Easing & number[])
		: undefined;
}

const PHASE_EASE = { enter: "--ease-soft", exit: "--ease-accelerate" } as const;

export const panelTransition = (
	component: "modal" | "drawer",
	phase: "enter" | "exit",
): Transition => ({
	duration: durationOf(`--duration-${component}-${phase}`),
	ease: easeOf(PHASE_EASE[phase]),
});

export const foldTransition = (): Transition => ({
	duration: durationOf("--duration-panel-fold"),
	ease: easeOf("--ease-soft"),
});

export const backdropTransition = (): Transition => ({
	duration: durationOf("--duration-backdrop"),
	ease: easeOf("--ease-soft"),
});
