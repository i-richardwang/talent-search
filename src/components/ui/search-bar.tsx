import { LoaderCircleIcon, SearchIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "#/lib/utils";
import { ActionIcon } from "./action-icon";
import { Icon } from "./icon";
import { Input } from "./input";

/*
 * 回车就搜，没有「搜索」按钮；清空同时搜一次空词。
 * expandable 模式默认收起为搜索图标，点开展开，失焦且没有字时收回。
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
	expandable = false,
}: {
	value: string;
	onChange: (value: string) => void;
	onSearch: (value: string) => void;
	placeholder: string;
	"aria-label": string;
	className?: string;
	disabled?: boolean;
	loading?: boolean;
	/** 紧凑工具栏中默认收起为放大镜图标，点击展开。 */
	expandable?: boolean;
}) {
	const root = useRef<HTMLElement>(null);
	const [expanded, setExpanded] = useState(false);
	const open = !expandable || expanded || Boolean(value);

	function focusInput() {
		requestAnimationFrame(() => {
			root.current?.querySelector("input")?.focus();
		});
	}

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
					size={expandable ? "small" : "middle"}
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
						) : undefined
					}
					type="search"
					value={value}
				/>
			</form>
		</search>
	);
}
