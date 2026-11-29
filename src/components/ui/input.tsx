"use client";

import { Input as BaseInput } from "@base-ui/react/input";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/lib/utils";

/*
 * 不传 `variant` 时浅色描边、深色填充，由 CSS 按 `.dark` 选，渲染时不读主题；
 * `borderless` 是嵌在别的面里的一行字。只有 AutoComplete 传 `variant`。
 */

export type InputVariant = "filled" | "borderless";
export type InputSize = "small" | "middle" | "large";

const SIZE = {
	large: "ui-input-size-large",
	middle: "ui-input-size-middle",
	small: "ui-input-size-small",
} as const;

/** 输入框外壳的类名，AutoComplete 也用它。 */
export function inputVariants({
	size,
	variant,
}: {
	size?: InputSize;
	variant?: InputVariant;
}) {
	return cn(
		"ui-input-root ui-input-invalid",
		SIZE[size ?? "middle"],
		variant ? `ui-input-${variant}` : "ui-input-auto",
	);
}

interface InputProps
	extends Omit<
		BaseInput.Props,
		"size" | "prefix" | "render" | "className" | "style"
	> {
	className?: string;
	invalid?: boolean;
	prefix?: ReactNode;
	size?: InputSize;
	suffix?: ReactNode;
	variant?: InputVariant;
}

export function Input({
	className,
	disabled,
	invalid,
	prefix,
	size = "middle",
	suffix,
	variant,
	...props
}: InputProps) {
	return (
		<div
			className={cn(inputVariants({ size, variant }), className)}
			data-disabled={disabled ? "" : undefined}
		>
			{prefix && <span className="ui-input-slot">{prefix}</span>}
			<BaseInput
				aria-invalid={invalid || undefined}
				className="ui-input-input"
				data-invalid={invalid ? "" : undefined}
				disabled={disabled}
				{...props}
			/>
			{suffix && <span className="ui-input-slot">{suffix}</span>}
		</div>
	);
}

interface TextAreaProps
	extends Omit<ComponentProps<"textarea">, "size" | "className" | "style"> {
	className?: string;
	invalid?: boolean;
	size?: InputSize;
	variant?: InputVariant;
}

/** 与 Input 同族的多行输入，复用自动描边/填充、聚焦环与校验红边令牌。 */
export function TextArea({
	className,
	disabled,
	invalid,
	rows = 3,
	size = "middle",
	variant,
	...props
}: TextAreaProps) {
	return (
		<div
			className={cn(
				inputVariants({ size, variant }),
				"ui-textarea-root",
				className,
			)}
			data-disabled={disabled ? "" : undefined}
		>
			<textarea
				aria-invalid={invalid || undefined}
				className="ui-input-input ui-textarea-input"
				data-invalid={invalid ? "" : undefined}
				disabled={disabled}
				rows={rows}
				{...props}
			/>
		</div>
	);
}
