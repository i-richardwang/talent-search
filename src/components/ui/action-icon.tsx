"use client";

import { Button, type ButtonProps } from "#/components/ui/button";
import { ICON_PRESET, Icon, type IconProps } from "#/components/ui/icon";
import { Tooltip, type TooltipProps } from "#/components/ui/tooltip";
import { cn } from "#/kernel/utils";

type ActionIconSize = "small" | "header" | "middle" | "floating";

export interface ActionIconProps
	extends Omit<
		ButtonProps,
		| "block"
		| "children"
		| "danger"
		| "htmlType"
		| "icon"
		| "loading"
		| "size"
		| "title"
		| "type"
	> {
	active?: boolean;
	glass?: boolean;
	icon?: IconProps["icon"];
	size?: ActionIconSize;
	title?: TooltipProps["title"];
	tooltipProps?: Omit<TooltipProps, "children" | "title">;
	variant?: "borderless" | "filled" | "outlined";
}

const PRESET = {
	floating: {
		blockSize: "var(--action-icon-size-middle)",
		borderRadius: "50%",
		button: "middle",
		icon: 18,
	},
	header: {
		blockSize: "var(--nav-header-action-size)",
		borderRadius: "var(--radius-sm)",
		button: "small",
		icon: 16,
	},
	middle: {
		blockSize: "var(--action-icon-size-middle)",
		borderRadius: "var(--radius-sm)",
		button: "middle",
		icon: ICON_PRESET.middle,
	},
	small: {
		blockSize: "var(--action-icon-size-small)",
		borderRadius: "var(--radius-xs)",
		button: "small",
		icon: ICON_PRESET.small,
	},
} as const;

const BUTTON_TYPE = {
	borderless: "text",
	filled: "fill",
	outlined: "default",
} as const;

export function ActionIcon({
	active,
	className,
	disabled,
	glass,
	icon,
	size = "middle",
	style,
	title,
	tooltipProps,
	variant = "borderless",
	...props
}: ActionIconProps) {
	const {
		blockSize,
		borderRadius,
		button: buttonSize,
		icon: iconSize,
	} = PRESET[size];
	// Tooltip 不会为触发器设置可访问名称，未传 aria-label 时回退到字符串 title。
	const ariaLabel =
		props["aria-label"] ?? (typeof title === "string" ? title : undefined);
	const button = (
		<Button
			{...props}
			aria-label={ariaLabel}
			className={cn(
				"ui-action-icon",
				active && "ui-action-icon-active",
				glass && "ui-action-icon-glass",
				className,
			)}
			disabled={disabled}
			htmlType="button"
			icon={
				icon ? (
					<Icon icon={icon} size={iconSize} style={{ pointerEvents: "none" }} />
				) : undefined
			}
			size={buttonSize}
			style={{
				borderRadius: `var(--action-icon-radius, ${borderRadius})`,
				height: blockSize,
				width: blockSize,
				...style,
			}}
			// 优先保留外部传入的 tabIndex，配合 Toolbar 漫游焦点。
			tabIndex={props.tabIndex ?? (disabled ? -1 : 0)}
			type={BUTTON_TYPE[variant]}
		/>
	);
	if (!title && !tooltipProps?.hotkey) return button;
	return (
		<Tooltip
			title={title}
			{...tooltipProps}
			className={cn("pointer-events-none", tooltipProps?.className)}
		>
			{button}
		</Tooltip>
	);
}

// 供 native-button.ts 识别为原生 <button> 触发器。
ActionIcon.displayName = "ActionIcon";
