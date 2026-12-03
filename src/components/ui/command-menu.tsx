"use client";

import { Dialog } from "@base-ui/react/dialog";
import {
	ArrowUpDownIcon,
	CornerDownLeftIcon,
	LoaderCircleIcon,
	type LucideIcon,
	SearchIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "./alert";
import { Button } from "./button";
import { Hotkey } from "./hotkey";
import { Icon } from "./icon";

export type CommandItem = {
	id: string;
	title: string;
	description?: string;
	icon?: LucideIcon;
	onSelect: () => void;
};

export type CommandGroup = {
	id: string;
	title: string;
	items: readonly CommandItem[];
};

export function CommandMenu({
	open,
	onOpenChange,
	query,
	onQueryChange,
	placeholder = "搜索页面、候选人、寻访清单或操作…",
	groups,
	loading = false,
	error = null,
	onRetry,
	emptyText = "没有找到匹配项",
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	query: string;
	onQueryChange: (next: string) => void;
	placeholder?: string;
	groups: readonly CommandGroup[];
	loading?: boolean;
	error?: string | null;
	onRetry?: () => void;
	emptyText?: string;
}) {
	const [activeIndex, setActiveIndex] = useState(0);
	const inputRef = useRef<HTMLInputElement>(null);
	const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

	const visibleGroups = useMemo(
		() => groups.filter((group) => group.items.length > 0),
		[groups],
	);
	const { flatItems, indexById } = useMemo(() => {
		const items = visibleGroups.flatMap((group) => group.items);
		return {
			flatItems: items,
			indexById: new Map(items.map((item, idx) => [item.id, idx])),
		};
	}, [visibleGroups]);

	useEffect(() => {
		if (!open) return;
		const frame = requestAnimationFrame(() => inputRef.current?.focus());
		return () => cancelAnimationFrame(frame);
	}, [open]);

	useEffect(() => {
		const active = flatItems[activeIndex];
		if (!active) return;
		itemRefs.current.get(active.id)?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, flatItems]);

	const safeIndex =
		flatItems.length > 0 ? Math.min(activeIndex, flatItems.length - 1) : -1;

	function handleOpenChange(next: boolean) {
		if (next) setActiveIndex(0);
		onOpenChange(next);
	}

	function handleQueryChange(next: string) {
		setActiveIndex(0);
		onQueryChange(next);
	}

	function run(item: CommandItem) {
		onOpenChange(false);
		item.onSelect();
	}

	return (
		<Dialog.Root onOpenChange={handleOpenChange} open={open}>
			<Dialog.Portal>
				<Dialog.Backdrop className="ui-command-backdrop" />
				<div className="ui-command-positioner">
					<Dialog.Popup
						aria-label="快捷命令面板"
						className="ui-command-popup"
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "ArrowDown" && flatItems.length > 0) {
								e.preventDefault();
								setActiveIndex((i) => (i + 1) % flatItems.length);
							} else if (e.key === "ArrowUp" && flatItems.length > 0) {
								e.preventDefault();
								setActiveIndex(
									(i) => (i - 1 + flatItems.length) % flatItems.length,
								);
							} else if (e.key === "Enter" && safeIndex >= 0) {
								const current = flatItems[safeIndex];
								if (current) {
									e.preventDefault();
									run(current);
								}
							}
						}}
					>
						<div className="ui-command-input-wrap">
							<Icon
								className="shrink-0 text-fg-tertiary"
								icon={loading ? LoaderCircleIcon : SearchIcon}
								size={16}
								spin={loading}
							/>
							<input
								aria-label={placeholder}
								className="ui-command-input"
								onChange={(e) => handleQueryChange(e.target.value)}
								placeholder={placeholder}
								ref={inputRef}
								type="text"
								value={query}
							/>
							<Hotkey keys="esc" variant="borderless" />
						</div>
						<div className="ui-command-body" role="listbox">
							{error && (
								<div className="p-2">
									<Alert
										action={
											onRetry && (
												<Button onClick={onRetry} size="small" type="text">
													重试
												</Button>
											)
										}
										title={error}
										type="error"
									/>
								</div>
							)}
							{visibleGroups.length > 0 ? (
								visibleGroups.map((group) => (
									<div key={group.id}>
										<div className="ui-command-group-label">{group.title}</div>
										{group.items.map((item) => {
											const index = indexById.get(item.id) ?? -1;
											const active = index === safeIndex;
											return (
												<button
													aria-selected={active}
													className="ui-command-item"
													data-active={active || undefined}
													key={item.id}
													onClick={() => run(item)}
													onMouseEnter={() => setActiveIndex(index)}
													ref={(node) => {
														if (node) itemRefs.current.set(item.id, node);
														else itemRefs.current.delete(item.id);
													}}
													role="option"
													type="button"
												>
													{item.icon && (
														<Icon
															className="ui-command-item-icon"
															icon={item.icon}
															size={18}
														/>
													)}
													<span className="ui-command-item-text">
														<span className="ui-command-item-title">
															{item.title}
														</span>
														{item.description && (
															<span className="ui-command-item-desc">
																{item.description}
															</span>
														)}
													</span>
												</button>
											);
										})}
									</div>
								))
							) : (
								<div className="ui-command-empty">
									{loading ? "正在搜索…" : emptyText}
								</div>
							)}
						</div>
						<div className="ui-command-footer">
							<span className="ui-command-footer-key">
								<Icon icon={CornerDownLeftIcon} size="small" />
								打开
							</span>
							<span className="ui-command-footer-key">
								<Icon icon={ArrowUpDownIcon} size="small" />
								选择
							</span>
						</div>
					</Dialog.Popup>
				</div>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
