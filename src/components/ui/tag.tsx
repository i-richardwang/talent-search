"use client";

import { type LucideIcon, X } from "lucide-react";
import type { ComponentProps, MouseEvent } from "react";
import { Icon } from "#/components/ui/icon";
import { cn } from "#/kernel/utils";

export type TagColor = "success" | "warning" | "error" | "info";

interface TagProps extends ComponentProps<"span"> {
	closable?: boolean;
	color?: TagColor;
	icon?: LucideIcon;
	onClose?: (event: MouseEvent<HTMLButtonElement>) => void;
	size?: "small" | "middle";
	variant?: "filled" | "outlined";
}

export function Tag({
	children,
	className,
	closable,
	color,
	icon,
	onClose,
	size = "middle",
	variant = "filled",
	...props
}: TagProps) {
	return (
		<span
			className={cn(
				"ui-tag",
				`ui-tag-size-${size}`,
				`ui-tag-variant-${variant}`,
				color && `ui-tag-color-${color}`,
				className,
			)}
			{...props}
		>
			{icon && <Icon icon={icon} />}
			{children}
			{closable && (
				<button
					aria-label={
						typeof children === "string" ? `移除 ${children}` : "关闭"
					}
					className="ui-tag-close"
					onClick={(event) => {
						event.stopPropagation();
						onClose?.(event);
					}}
					type="button"
				>
					<X size={12} />
				</button>
			)}
		</span>
	);
}
