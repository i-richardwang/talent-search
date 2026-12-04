"use client";

import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "./icon";

type ToggleGroupOption<Value extends string = string> = {
	value: Value;
	label?: ReactNode;
	icon?: LucideIcon;
	title?: string;
};

export function ToggleGroup<Value extends string = string>({
	"aria-label": ariaLabel,
	onChange,
	options,
	value,
}: {
	"aria-label": string;
	onChange: (value: Value) => void;
	options: readonly ToggleGroupOption<Value>[];
	value: Value;
}) {
	return (
		<BaseToggleGroup<Value>
			aria-label={ariaLabel}
			className="ui-toggle-group"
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
					className="ui-toggle-group-item"
					key={option.value}
					title={option.title}
					value={option.value}
				>
					{option.icon && <Icon icon={option.icon} size="small" />}
					{option.label != null && <span>{option.label}</span>}
				</Toggle>
			))}
		</BaseToggleGroup>
	);
}
