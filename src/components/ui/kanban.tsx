"use client";

import {
	EyeOffIcon,
	MoreHorizontalIcon,
	PanelRightCloseIcon,
	PanelRightOpenIcon,
} from "lucide-react";
import { type DragEvent, type ReactNode, useState } from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import {
	DropdownMenuPopup,
	DropdownMenuPortal,
	DropdownMenuPositioner,
	DropdownMenuRoot,
	DropdownMenuTrigger,
	renderDropdownMenuItems,
} from "./dropdown-menu";
import { Icon } from "./icon";
import { Text } from "./text";
import { Tooltip } from "./tooltip";

export type KanbanColumnSpec<T> = {
	key: string;
	label: string;
	indicator?: ReactNode;
	items: readonly T[];
	droppable?: boolean;
	hideable?: boolean;
	emptyText?: string;
};

export function KanbanBoard<T>({
	columns,
	hiddenKeys = [],
	hiddenCollapsed = true,
	onHideColumn,
	onRestoreColumn,
	onToggleHiddenCollapsed,
	getItemId,
	canDragItem,
	canDropInColumn,
	onMoveItem,
	renderCard,
	className,
}: {
	columns: readonly KanbanColumnSpec<T>[];
	hiddenKeys?: readonly string[];
	hiddenCollapsed?: boolean;
	onHideColumn?: (columnKey: string) => void;
	onRestoreColumn?: (columnKey: string) => void;
	onToggleHiddenCollapsed?: (collapsed: boolean) => void;
	getItemId: (item: T) => string;
	canDragItem?: (item: T, columnKey: string) => boolean;
	canDropInColumn?: (item: T, targetColumnKey: string) => boolean;
	onMoveItem?: (
		item: T,
		fromColumnKey: string,
		toColumnKey: string,
	) => Promise<void> | void;
	renderCard: (item: T, columnKey: string) => ReactNode;
	className?: string;
}) {
	const [dragging, setDragging] = useState<{
		id: string;
		item: T;
		fromColumnKey: string;
	} | null>(null);
	const [overColumnKey, setOverColumnKey] = useState<string | null>(null);

	const hiddenSet = new Set(hiddenKeys);
	const visibleColumns = columns.filter((col) => !hiddenSet.has(col.key));
	const hiddenColumns = columns.filter((col) => hiddenSet.has(col.key));

	function isColumnDroppable(col: KanbanColumnSpec<T>) {
		if (!dragging) return Boolean(col.droppable);
		if (!col.droppable) return false;
		if (dragging.fromColumnKey === col.key) return true;
		return canDropInColumn ? canDropInColumn(dragging.item, col.key) : true;
	}

	function handleDragOver(e: DragEvent, col: KanbanColumnSpec<T>) {
		if (!dragging || !isColumnDroppable(col)) return;
		if (dragging.fromColumnKey === col.key) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = "move";
		if (overColumnKey !== col.key) setOverColumnKey(col.key);
	}

	function handleDrop(e: DragEvent, col: KanbanColumnSpec<T>) {
		e.preventDefault();
		const active = dragging;
		setDragging(null);
		setOverColumnKey(null);
		if (!active || !onMoveItem) return;
		if (active.fromColumnKey === col.key) return;
		if (!col.droppable) return;
		if (canDropInColumn && !canDropInColumn(active.item, col.key)) return;
		void onMoveItem(active.item, active.fromColumnKey, col.key);
	}

	return (
		<div className={cn("ui-kanban-board", className)}>
			{visibleColumns.map((col) => {
				const droppable = isColumnDroppable(col);
				const showDropActive =
					Boolean(dragging) &&
					overColumnKey === col.key &&
					dragging?.fromColumnKey !== col.key &&
					droppable;
				const showNotDroppable = Boolean(dragging) && !droppable;

				return (
					<section
						aria-label={col.label}
						className="ui-kanban-column"
						data-drop-active={showDropActive || undefined}
						data-not-droppable={showNotDroppable || undefined}
						key={col.key}
						onDragLeave={(e) => {
							if (
								!(
									e.relatedTarget instanceof Node &&
									e.currentTarget.contains(e.relatedTarget)
								)
							) {
								setOverColumnKey((current) =>
									current === col.key ? null : current,
								);
							}
						}}
						onDragOver={(e) => handleDragOver(e, col)}
						onDrop={(e) => handleDrop(e, col)}
					>
						<div className="ui-kanban-header">
							{col.indicator}
							<Text className="truncate" size="sm" weight="medium">
								{col.label}
							</Text>
							<Text className="tabular-nums" size="xs" type="secondary">
								{col.items.length}
							</Text>
							{col.hideable !== false && onHideColumn && (
								<div className="ui-kanban-header-actions ui-kanban-col-action">
									<DropdownMenuRoot>
										<DropdownMenuTrigger>
											<ActionIcon
												aria-label={`${col.label}列操作`}
												icon={MoreHorizontalIcon}
												size="small"
												title="列操作"
											/>
										</DropdownMenuTrigger>
										<DropdownMenuPortal>
											<DropdownMenuPositioner align="end">
												<DropdownMenuPopup>
													{renderDropdownMenuItems([
														{
															key: "hide",
															icon: EyeOffIcon,
															label: "隐藏此列",
															onClick: () => onHideColumn(col.key),
														},
													])}
												</DropdownMenuPopup>
											</DropdownMenuPositioner>
										</DropdownMenuPortal>
									</DropdownMenuRoot>
								</div>
							)}
						</div>
						<div className="ui-kanban-body">
							{col.items.length > 0 ? (
								col.items.map((item) => {
									const id = getItemId(item);
									const draggable = Boolean(
										onMoveItem &&
											(canDragItem ? canDragItem(item, col.key) : true),
									);
									const isDragging = dragging?.id === id;
									return (
										<article
											className="ui-kanban-card"
											data-draggable={draggable || undefined}
											data-dragging={isDragging || undefined}
											draggable={draggable}
											key={id}
											onDragEnd={() => {
												setDragging(null);
												setOverColumnKey(null);
											}}
											onDragStart={(e) => {
												if (!draggable) return;
												e.dataTransfer.effectAllowed = "move";
												e.dataTransfer.setData("text/plain", id);
												setDragging({ id, item, fromColumnKey: col.key });
											}}
										>
											{renderCard(item, col.key)}
										</article>
									);
								})
							) : (
								<div className="ui-kanban-empty">
									{col.emptyText ?? "暂无成员"}
								</div>
							)}
						</div>
					</section>
				);
			})}

			{hiddenColumns.length > 0 && onRestoreColumn && (
				<aside
					aria-label="已隐藏列"
					className="ui-kanban-hidden-panel"
					style={{ width: hiddenCollapsed ? 36 : 220 }}
				>
					{hiddenCollapsed ? (
						<Tooltip title={`已隐藏列 (${hiddenColumns.length})`}>
							<button
								className="ui-kanban-hidden-collapsed"
								onClick={() => onToggleHiddenCollapsed?.(false)}
								type="button"
							>
								<Icon icon={PanelRightOpenIcon} size={16} />
								<span className="ui-kanban-vertical-label">
									已隐藏列 · {hiddenColumns.length}
								</span>
							</button>
						</Tooltip>
					) : (
						<>
							<button
								className="ui-kanban-hidden-header"
								onClick={() => onToggleHiddenCollapsed?.(true)}
								type="button"
							>
								<Text size="sm" weight="medium">
									已隐藏列
								</Text>
								<Text
									className="ms-auto tabular-nums"
									size="xs"
									type="tertiary"
								>
									{hiddenColumns.length}
								</Text>
								<Icon icon={PanelRightCloseIcon} size={16} />
							</button>
							<div className="ui-kanban-hidden-list">
								{hiddenColumns.map((col) => (
									<button
										className="ui-kanban-hidden-card"
										key={col.key}
										onClick={() => onRestoreColumn(col.key)}
										title={`恢复「${col.label}」列`}
										type="button"
									>
										{col.indicator}
										<span className="min-w-0 flex-1 truncate">{col.label}</span>
										<Text className="tabular-nums" size="xs" type="tertiary">
											{col.items.length}
										</Text>
									</button>
								))}
							</div>
						</>
					)}
				</aside>
			)}
		</div>
	);
}
