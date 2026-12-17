"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import {
	type ReactNode,
	type PointerEvent as ReactPointerEvent,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "#/kernel/utils";
import { defaultPortalContainer } from "./floating";

export type KanbanColumnSpec<T, K extends string = string> = {
	key: K;
	label: string;
	items: readonly T[];
	droppable?: boolean;
	emptyText: string;
};

const DRAG_THRESHOLD = 4;
const EDGE = 48;
const EDGE_SPEED = 16;

type Drag<T, K extends string> = {
	id: string;
	item: T;
	from: K;
	width: number;
	dx: number;
	dy: number;
	x: number;
	y: number;
};

const columnAt = (x: number, y: number) =>
	document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-kanban-column]")
		?.dataset.kanbanColumn ?? null;

export function KanbanBoard<T, K extends string = string>({
	columns,
	getItemId,
	canDragItem,
	onMoveItem,
	renderCard,
}: {
	columns: readonly KanbanColumnSpec<T, K>[];
	getItemId: (item: T) => string;
	canDragItem?: (item: T, columnKey: K) => boolean;
	onMoveItem?: (
		item: T,
		fromColumnKey: K,
		toColumnKey: K,
	) => Promise<void> | void;
	renderCard: (item: T, columnKey: K) => ReactNode;
}) {
	const [drag, setDrag] = useState<Drag<T, K> | null>(null);
	const [overKey, setOverKey] = useState<string | null>(null);
	const board = useRef<HTMLDivElement>(null);
	const pointer = useRef({ x: 0, y: 0 });
	const dragging = drag !== null;
	const held = useRef<{ id: string; extra: boolean } | null>(null);
	const placed = useRef(new Map<string, K>());
	// 记录最近一次交互来源，卡片跨列后仅键盘操作才显示焦点环。
	const keyboard = useRef(false);

	// 卡片跨列会重新挂载导致焦点掉回 body，此处将焦点恢复到目标列对应元素。
	useLayoutEffect(() => {
		const before = placed.current;
		placed.current = new Map(
			columns.flatMap((col) =>
				col.items.map((item) => [getItemId(item), col.key] as const),
			),
		);
		const card = held.current;
		const to = card && placed.current.get(card.id);
		if (!card || !to || before.get(card.id) === to) return;
		if (document.activeElement && document.activeElement !== document.body)
			return;
		board.current
			?.querySelector(`[data-kanban-item="${CSS.escape(card.id)}"]`)
			?.querySelector<HTMLElement>(
				card.extra
					? ".ui-kanban-card-extra :is(a, button)"
					: ".ui-kanban-card-link",
			)
			?.focus({ focusVisible: keyboard.current });
	});

	useEffect(() => {
		if (!dragging) return;
		let frame = 0;
		const step = () => {
			const el = board.current;
			if (el) {
				const { left, right } = el.getBoundingClientRect();
				const { x, y } = pointer.current;
				const push =
					x < left + EDGE
						? -(left + EDGE - x) / EDGE
						: x > right - EDGE
							? (x - (right - EDGE)) / EDGE
							: 0;
				if (push !== 0) {
					el.scrollLeft += Math.max(-1, Math.min(1, push)) * EDGE_SPEED;
					setOverKey(columnAt(x, y));
				}
			}
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
		return () => cancelAnimationFrame(frame);
	}, [dragging]);

	function startPointer(
		event: ReactPointerEvent<HTMLElement>,
		item: T,
		id: string,
		from: K,
	) {
		if (event.button !== 0 || event.pointerType === "touch") return;
		const rect = event.currentTarget.getBoundingClientRect();
		const startX = event.clientX;
		const startY = event.clientY;
		let active: Drag<T, K> | null = null;

		const move = (ev: PointerEvent) => {
			pointer.current = { x: ev.clientX, y: ev.clientY };
			if (!active) {
				if (
					Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD
				)
					return;
				window.getSelection()?.removeAllRanges();
				active = {
					dx: startX - rect.left,
					dy: startY - rect.top,
					from,
					id,
					item,
					width: rect.width,
					x: ev.clientX,
					y: ev.clientY,
				};
			}
			active = { ...active, x: ev.clientX, y: ev.clientY };
			setDrag(active);
			setOverKey(columnAt(ev.clientX, ev.clientY));
		};

		const finish = (drop: { x: number; y: number } | null) => {
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", cancel);
			window.removeEventListener("keydown", onEscape, true);
			setDrag(null);
			setOverKey(null);
			if (!active) return;
			// 拦截拖拽释放后的紧随 click 事件，避免误触卡片链接。
			const swallow = (ev: MouseEvent) => {
				ev.preventDefault();
				ev.stopPropagation();
			};
			window.addEventListener("click", swallow, { capture: true, once: true });
			setTimeout(() => window.removeEventListener("click", swallow, true));
			if (!drop || !onMoveItem) return;
			const to = columnAt(drop.x, drop.y);
			const target = columns.find((col) => col.key === to);
			if (target?.droppable && target.key !== active.from)
				void onMoveItem(active.item, active.from, target.key);
		};
		const up = (ev: PointerEvent) => finish({ x: ev.clientX, y: ev.clientY });
		const cancel = () => finish(null);
		const onEscape = (ev: KeyboardEvent) => {
			if (ev.key !== "Escape" || !active) return;
			ev.preventDefault();
			ev.stopPropagation();
			finish(null);
		};

		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", cancel);
		window.addEventListener("keydown", onEscape, true);
	}

	return (
		<div
			className="ui-kanban-board"
			data-dragging={dragging || undefined}
			ref={board}
		>
			{columns.map((col) => (
				<section
					aria-label={col.label}
					className="ui-kanban-column"
					data-drop-active={
						(drag &&
							overKey === col.key &&
							drag.from !== col.key &&
							col.droppable) ||
						undefined
					}
					data-kanban-column={col.key}
					data-not-droppable={(drag && !col.droppable) || undefined}
					key={col.key}
				>
					<div className="ui-kanban-header">{col.label}</div>
					<div className="ui-kanban-body">
						{col.items.length > 0 ? (
							col.items.map((item) => {
								const id = getItemId(item);
								const draggable = Boolean(
									onMoveItem &&
										(canDragItem ? canDragItem(item, col.key) : true),
								);
								return (
									<article
										className="ui-kanban-card"
										data-draggable={draggable || undefined}
										data-dragging={drag?.id === id || undefined}
										data-kanban-item={id}
										key={id}
										// Portal 内的菜单事件沿 React 树冒泡到卡片；DOM 不在卡片内的焦点归入 extra 区域。
										onBlur={(event) => {
											if (event.relatedTarget) held.current = null;
										}}
										onFocus={(event) => {
											const target = event.target as Element;
											held.current = {
												extra:
													!event.currentTarget.contains(target) ||
													target.closest(".ui-kanban-card-extra") !== null,
												id,
											};
										}}
										onKeyDown={() => {
											keyboard.current = true;
										}}
										onPointerDown={(event) => {
											keyboard.current = false;
											if (draggable) startPointer(event, item, id, col.key);
										}}
									>
										{renderCard(item, col.key)}
									</article>
								);
							})
						) : (
							<div className="ui-kanban-empty">{col.emptyText}</div>
						)}
					</div>
				</section>
			))}

			{drag &&
				createPortal(
					<div
						aria-hidden
						className="ui-kanban-overlay"
						style={{
							left: drag.x - drag.dx,
							top: drag.y - drag.dy,
							width: drag.width,
						}}
					>
						{renderCard(drag.item, drag.from)}
					</div>,
					defaultPortalContainer() ?? document.body,
				)}
		</div>
	);
}

export function KanbanCard({
	extra,
	children,
}: {
	extra?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="ui-kanban-card-content">
			<div className="ui-kanban-card-main">{children}</div>
			{extra && <div className="ui-kanban-card-extra">{extra}</div>}
		</div>
	);
}

export function KanbanCardLink({
	className,
	render,
	...props
}: useRender.ComponentProps<"a">) {
	return useRender({
		defaultTagName: "a",
		props: mergeProps<"a">(props, {
			className: cn("ui-kanban-card-link", className),
		}),
		render,
	});
}
