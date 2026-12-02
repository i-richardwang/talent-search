"use client";

import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "#/lib/utils";
import { Icon } from "./icon";

type ToggleGroupOption<Value extends string = string> = {
	value: Value;
	label?: ReactNode;
	icon?: LucideIcon;
	title?: string;
	disabled?: boolean;
};

export function ToggleGroup<Value extends string = string>({
	"aria-label": ariaLabel,
	className,
	disabled,
	onChange,
	options,
	size = "middle",
	value,
	variant = "outlined",
}: {
	"aria-label"?: string;
	className?: string;
	disabled?: boolean;
	onChange: (value: Value) => void;
	options: readonly ToggleGroupOption<Value>[];
	size?: "middle" | "small";
	value: Value;
	variant?: "outlined" | "borderless";
}) {
	return (
		<BaseToggleGroup<Value>
			aria-label={ariaLabel}
			className={cn(
				"ui-toggle-group",
				variant === "outlined"
					? "ui-toggle-group-outlined"
					: "ui-toggle-group-borderless",
				className,
			)}
			disabled={disabled}
			onValueChange={(next) => {
				const picked = next[0];
				if (picked != null) onChange(picked);
			}}
			value={[value]}
		>
			{options.map((option) => (
				<Toggle<Value>
					aria-label={
						option.title ??
						(typeof option.label === "string" ? option.label : undefined)
					}
					className={cn(
						"ui-toggle-group-item",
						size === "small"
							? "ui-toggle-group-item-small"
							: "ui-toggle-group-item-middle",
						variant === "outlined" && "ui-toggle-group-item-outlined",
					)}
					disabled={option.disabled}
					key={option.value}
					title={option.title}
					value={option.value}
				>
					{option.icon && <Icon icon={option.icon} size={14} />}
					{option.label != null && <span>{option.label}</span>}
				</Toggle>
			))}
		</BaseToggleGroup>
	);
}
