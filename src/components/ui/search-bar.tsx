import { LoaderCircleIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import { Hotkey, matchesHotkey } from "./hotkey";
import { Icon } from "./icon";
import { Input } from "./input";

/*
 * 回车就搜，没有「搜索」按钮；清空同时搜一次空词。整页上按 mod+k 把焦点移进框里：
 * 一页只放一个 SearchBar。
 */

const HOTKEY = "mod+k";

export function SearchBar({
	value,
	onChange,
	onSearch,
	placeholder,
	"aria-label": ariaLabel,
	className,
	disabled,
	loading,
}: {
	value: string;
	onChange: (value: string) => void;
	onSearch: (value: string) => void;
	placeholder: string;
	"aria-label": string;
	className?: string;
	disabled?: boolean;
	loading?: boolean;
}) {
	const root = useRef<HTMLElement>(null);

	useEffect(() => {
		if (disabled) return;
		const onKey = (event: KeyboardEvent) => {
			if (!matchesHotkey(event, HOTKEY)) return;
			event.preventDefault();
			root.current?.querySelector("input")?.focus();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [disabled]);

	return (
		<search className={cn("ui-search-bar", className)} ref={root}>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					if (!disabled) onSearch(value.trim());
				}}
			>
				<Input
					aria-label={ariaLabel}
					disabled={disabled}
					onChange={(event) => onChange(event.target.value)}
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
					suffix={
						value &&
						!disabled && (
							<ActionIcon
								aria-label="清空"
								icon={XIcon}
								onClick={() => {
									onChange("");
									onSearch("");
								}}
								size="small"
							/>
						)
					}
					type="search"
					value={value}
				/>
			</form>
			{!value && !disabled && (
				<Hotkey className="ui-search-bar-short-key" compact keys={HOTKEY} />
			)}
		</search>
	);
}
