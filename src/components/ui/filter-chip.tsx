import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";
import { Icon } from "./icon";

export function FilterChip({
	children,
	dashed = false,
}: {
	children: ReactNode;
	dashed?: boolean;
}) {
	return (
		<span className={cn("ui-filter-chip", dashed && "ui-filter-chip-dashed")}>
			{children}
		</span>
	);
}

export function FilterChipTrigger({
	className,
	...props
}: ComponentProps<"button">) {
	return (
		<button
			className={cn("ui-filter-chip-trigger", className)}
			type="button"
			{...props}
		/>
	);
}

// 供 native-button.ts 识别为原生 <button> 触发器。
FilterChipTrigger.displayName = "FilterChipTrigger";

/** 没有菜单可开的条件：只看，不能点。 */
export function FilterChipLabel({ children }: { children: ReactNode }) {
	return <span className="ui-filter-chip-label">{children}</span>;
}

export function FilterChipValue({ children }: { children: ReactNode }) {
	return <span className="ui-filter-chip-value">{children}</span>;
}

export function FilterChipNote({ children }: { children: ReactNode }) {
	return <span className="ui-filter-chip-note">{children}</span>;
}

export function FilterChipClear({
	label,
	onClear,
}: {
	label: string;
	onClear: () => void;
}) {
	return (
		<button
			aria-label={label}
			className="ui-filter-chip-clear"
			onClick={onClear}
			title={label}
			type="button"
		>
			<Icon icon={X} size={12} />
		</button>
	);
}
