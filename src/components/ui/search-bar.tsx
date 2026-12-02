import { LoaderCircleIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import { Hotkey, matchesHotkey } from "./hotkey";
import { Icon } from "./icon";
import { Input, type InputSize } from "./input";

/*
 * 回车就搜，没有「搜索」按钮；清空同时搜一次空词。
 * expandable 模式默认收起为搜索图标，点开或按可选快捷键展开。
 */

export function SearchBar({
	value,
	onChange,
	onSearch,
	placeholder,
	"aria-label": ariaLabel,
	className,
	disabled,
	loading,
	size = "middle",
	expandable = false,
	hotkey,
}: {
	value: string;
	onChange: (value: string) => void;
	onSearch: (value: string) => void;
	placeholder: string;
	"aria-label": string;
	className?: string;
	disabled?: boolean;
	loading?: boolean;
	size?: InputSize;
	/** 紧凑工具栏中默认收起为放大镜图标，点击平滑展开。 */
	expandable?: boolean;
	/** 可选的聚焦快捷键（不传时不抢占全局 ⌘K 命令面板）。 */
	hotkey?: string;
}) {
	const root = useRef<HTMLElement>(null);
	const [expanded, setExpanded] = useState(false);
	const open = !expandable || expanded || Boolean(value);

	function focusInput() {
		requestAnimationFrame(() => {
			root.current?.querySelector("input")?.focus();
		});
	}

	const onKey = useEffectEvent((event: KeyboardEvent) => {
		if (!hotkey || !matchesHotkey(event, hotkey)) return;
		event.preventDefault();
		if (expandable) setExpanded(true);
		focusInput();
	});

	useEffect(() => {
		if (disabled || !hotkey) return;
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [disabled, hotkey]);

	if (expandable && !open) {
		return (
			<ActionIcon
				aria-label={ariaLabel}
				className={className}
				disabled={disabled}
				icon={SearchIcon}
				onClick={() => {
					setExpanded(true);
					focusInput();
				}}
				size="small"
				title={placeholder}
				tooltipProps={hotkey ? { hotkey } : undefined}
			/>
		);
	}

	return (
		<search
			className={cn(
				"ui-search-bar",
				expandable && "w-52 max-w-full",
				className,
			)}
			ref={root}
		>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					if (!disabled) onSearch(value.trim());
				}}
			>
				<Input
					aria-label={ariaLabel}
					disabled={disabled}
					onBlur={() => {
						if (expandable && !value) setExpanded(false);
					}}
					onChange={(event) => onChange(event.target.value)}
					onKeyDown={(event) => {
						if (expandable && event.key === "Escape" && !value) {
							event.stopPropagation();
							setExpanded(false);
						}
					}}
					placeholder={placeholder}
					prefix={
						<span
							aria-hidden
							className="ui-search-bar-feedback"
							data-loading={loading || undefined}
						>
							<Icon
								className="ui-search-bar-icon"
								icon={SearchIcon}
								size="small"
							/>
							{loading && (
								<span className="ui-search-bar-spinner">
									<Icon icon={LoaderCircleIcon} size="small" spin />
								</span>
							)}
						</span>
					}
					size={expandable ? "small" : size}
					suffix={
						value && !disabled ? (
							<ActionIcon
								aria-label="清空"
								icon={XIcon}
								onClick={() => {
									onChange("");
									onSearch("");
									if (expandable) setExpanded(false);
								}}
								size="small"
							/>
						) : !disabled && !expandable && hotkey ? (
							<Hotkey
								className="ui-search-bar-short-key"
								compact
								keys={hotkey}
							/>
						) : undefined
					}
					type="search"
					value={value}
				/>
			</form>
		</search>
	);
}
