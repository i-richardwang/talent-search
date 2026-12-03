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
import { cn } from "#/lib/utils";
import { defaultPortalContainer } from "./floating";

/*
 * 看板，照 lobehub 任务看板：浅底无描边的列，卡片轻投影；列名 14px。列都直接画出来，
 * 宽处等分铺满，每列不窄于 240px，放不下时横向滚动。
 * 拖一张卡时它浮起来跟着指针走，原位留空；能放的列悬停描主色，不能放的列变淡。
 * 拖到看板左右边缘时看板跟着滚，Esc 取消。拖动只认鼠标和笔，手指在看板上照常滚动；
 * 键盘和触屏换列走卡片 `extra` 里的菜单。拿着焦点的卡换了一列，焦点跟着它过去，
 * 落在原来的位置（`extra` 里的按钮或卡片链接），不掉回页顶。
 * 列里不写人数：阶段分布不是要动手的数字。
 *
 * 卡片的内容放进 `KanbanCard`：里面一条 `KanbanCardLink` 的覆盖层铺满整张卡当点击面，
 * 卡上的动作放 `extra`，压在覆盖层上、靠右上角，不进链接。
 */

export type KanbanColumnSpec<T, K extends string = string> = {
	key: K;
	label: string;
	items: readonly T[];
	droppable?: boolean;
	emptyText: string;
};

/** 指针按下后移动多远才算开始拖，短于它是一次点击。 */
const DRAG_THRESHOLD = 4;
/** 离看板左右边缘多近开始自动滚，以及每帧最多滚多远。 */
const EDGE = 48;
const EDGE_SPEED = 16;

type Drag<T, K extends string> = {
	id: string;
	item: T;
	from: K;
	width: number;
	/** 指针相对卡片左上角的位置，浮起的卡片按它跟手。 */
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
	/** 焦点在哪张卡里、在 `extra` 那一格（含从它打开的菜单）还是卡片链接上。 */
	const held = useRef<{ id: string; extra: boolean } | null>(null);
	/** 上一次画的时候每张卡在哪一列。 */
	const placed = useRef(new Map<string, K>());
	/** 最近一次是按键还是指针：焦点跟过去时只有按键才画焦点框，和菜单收起时还焦点一样。 */
	const keyboard = useRef(false);

	// 卡换了列就是换了一个元素，原来拿着焦点的那个没了，焦点落到 body 上：把它放回新的那张卡。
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

	// 拖到边缘时按帧滚看板，滚动之后指针下面换了列也跟着认。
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
			// 拖完松手时指针下的那一下点击不算：卡片里的链接不跟着打开。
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
										// 菜单弹在 portal 里，焦点、按键和指针事件照 React 的树冒到卡上：不在卡里的焦点算 extra 那一格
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

/** 卡片的标题，也是整张卡的链接；`render` 传路由的 `<Link>`。 */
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
