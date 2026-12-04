import { animate, type MotionValue, motionValue } from "motion";
import { foldTransition } from "./motion-token";

// 维护两个独立 MotionValue 以在拖动与折叠时绕过 React 重渲染：
// size 控制外框宽度（收起时归零），content 保持内容原宽，避免收起过程中内部重排。

export type PanelPlacement = "left" | "right";

const KEY_STEP = 10;
const KEY_STEP_FAST = 50;

const SCREEN_DELTA: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

const GROW: Record<PanelPlacement, 1 | -1> = { left: 1, right: -1 };

export interface PanelOptions {
	defaultSize: number;
	expand: boolean;
	max?: number;
	min: number;
	onExpandChange?: (expand: boolean) => void;
	onSizeChange?: (size: number) => void;
	placement: PanelPlacement;
	size: number;
}

interface PanelState {
	dragging: boolean;
	folding: boolean;
}

interface KeyInput {
	key: string;
	preventDefault: () => void;
	shiftKey: boolean;
}

const clamp = (value: number, min: number, max: number) =>
	Math.min(Math.max(value, min), max);

// 命令式 animate() 不受 MotionConfig 约束，需单独读取系统减少动态效果偏好。
const reducedMotion = () =>
	typeof matchMedia === "function" &&
	matchMedia("(prefers-reduced-motion: reduce)").matches;

let locks = 0;
let saved = { cursor: "", userSelect: "" };

// 引用计数管理 body 拖拽锁，避免多实例并发拖拽时提前还原样式。
function lockBody(onEscape: () => void) {
	const { style } = document.body;
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape") {
			event.preventDefault();
			onEscape();
		}
	};
	if (locks === 0)
		saved = { cursor: style.cursor, userSelect: style.userSelect };
	locks += 1;
	style.cursor = "col-resize";
	style.userSelect = "none";
	addEventListener("keydown", onKeyDown, true);
	return () => {
		locks -= 1;
		if (locks === 0) Object.assign(style, saved);
		removeEventListener("keydown", onKeyDown, true);
	};
}

export function createPanelController(initial: PanelOptions) {
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of listeners) listener();
	};

	let element: HTMLElement | null = null;
	let options = initial;
	let target = initial.expand ? initial.size : 0;
	let state: PanelState = { dragging: false, folding: false };
	let unlock: (() => void) | undefined;
	let foldTo = target;
	// 首帧前直接跳到目标宽度（如水合后恢复持久化宽度），不播放过渡动画。
	let settled = false;

	const size: MotionValue<number> = motionValue(target);
	const content: MotionValue<number> = motionValue(initial.size);
	const session = { max: 0, min: 0, sign: 1, start: 0 };

	const patch = (next: Partial<PanelState>) => {
		const changed = (Object.keys(next) as (keyof PanelState)[]).some(
			(key) => state[key] !== next[key],
		);
		if (!changed) return;
		state = { ...state, ...next };
		notify();
	};

	const bounds = () => {
		const min = Math.max(0, options.min);
		const max =
			options.max === undefined
				? Number.POSITIVE_INFINITY
				: Math.max(min, options.max);
		return { max, min };
	};

	const growSign = () =>
		GROW[options.placement] *
		(element && getComputedStyle(element).direction === "rtl" ? -1 : 1);

	const transition = () =>
		reducedMotion() || !settled ? { duration: 0 } : foldTransition();

	const fold = (to: number) => {
		foldTo = to;
		patch({ folding: true });
		if (size.get() === 0) content.jump(to || content.get());
		else if (to > 0) animate(content, to, transition());
		animate(size, to, transition());
	};

	const release = () => {
		unlock?.();
		unlock = undefined;
	};

	const stopDragging = () => {
		release();
		patch({ dragging: false });
	};

	const drag = {
		cancel: () => {
			if (!state.dragging) return;
			size.jump(session.start);
			content.jump(session.start);
			stopDragging();
		},
		end: () => {
			if (!state.dragging) return;
			const committed = size.get();
			stopDragging();
			options.onSizeChange?.(committed);
		},
		move: (offsetX: number) => {
			if (!state.dragging) return;
			const next = Math.round(
				clamp(session.start + offsetX * session.sign, session.min, session.max),
			);
			size.jump(next);
			content.jump(next);
		},
		start: () => {
			Object.assign(session, {
				...bounds(),
				sign: growSign(),
				start: size.get(),
			});
			release();
			unlock = lockBody(drag.cancel);
			patch({ dragging: true, folding: false });
		},
	};

	const resizeByKey = (event: KeyInput) => {
		if (event.key === "Enter" || event.key === " ") {
			if (!options.onExpandChange) return;
			event.preventDefault();
			options.onExpandChange(!options.expand);
			return;
		}
		const { max, min } = bounds();
		const fast =
			event.shiftKey || event.key === "PageUp" || event.key === "PageDown";
		const step = (fast ? KEY_STEP_FAST : KEY_STEP) * growSign();
		const moves: Record<string, number> = {
			End: Number.isFinite(max) ? max : target,
			Home: min,
			PageDown: target + step,
			PageUp: target - step,
		};
		const screen = SCREEN_DELTA[event.key];
		const next =
			screen === undefined ? moves[event.key] : target + screen * step;
		if (next === undefined) return;
		event.preventDefault();
		const value = clamp(next, min, max);
		if (!options.expand && value > 0) options.onExpandChange?.(true);
		options.onSizeChange?.(value);
	};

	const sync = (next: PanelOptions) => {
		options = next;
		const value = next.expand ? next.size : 0;
		if (size.get() === 0 && value > 0) content.jump(next.size);
		if (value !== target) {
			target = value;
			notify();
		}
		if (state.dragging) return;
		if (size.get() === target) {
			// 快速反向切换时 size 可能仍等于新 target，需显式停止残留动画避免过冲。
			size.stop();
			content.stop();
			if (state.folding) {
				patch({ folding: false });
				content.jump(target || content.get());
			}
			foldTo = target;
		} else if (!state.folding || foldTo !== target) {
			fold(target);
		}
	};

	return {
		attach: (node: HTMLElement) => {
			element = node;
			const frame = requestAnimationFrame(() => {
				settled = true;
			});
			const stopSettle = size.on("animationComplete", () => {
				if (size.get() === target) patch({ folding: false });
			});
			return () => {
				cancelAnimationFrame(frame);
				stopSettle();
				release();
				element = null;
			};
		},
		bounds,
		drag,
		motion: { content, size },
		reset: () => {
			if (!options.expand) options.onExpandChange?.(true);
			options.onSizeChange?.(options.defaultSize);
		},
		resizeByKey,
		get state() {
			return state;
		},
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		sync,
		get target() {
			return target;
		},
	};
}

export type PanelController = ReturnType<typeof createPanelController>;
