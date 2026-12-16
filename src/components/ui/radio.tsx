"use client";

import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";

type BaseRadioProps = Omit<
	ComponentProps<typeof BaseRadio.Root>,
	"className" | "style" | "render" | "children"
>;

interface RadioProps extends BaseRadioProps {
	children: ReactNode;
	row?: boolean;
	className?: string;
}

export function Radio({ children, row, className, ...rest }: RadioProps) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: 圆点就是这层标签里的控件
		<label className={cn("ui-radio-label", row && "ui-radio-row", className)}>
			<BaseRadio.Root className="ui-radio" {...rest}>
				<BaseRadio.Indicator className="ui-radio-indicator" />
			</BaseRadio.Root>
			<span className="ui-radio-text">{children}</span>
		</label>
	);
}

type BaseRadioGroupProps = Omit<
	BaseRadioGroup.Props<string>,
	"className" | "style" | "render" | "children" | "onValueChange" | "onChange"
>;

interface RadioGroupProps extends BaseRadioGroupProps {
	children?: ReactNode;
	className?: string;
	onChange?: (value: string) => void;
}

export function RadioGroup({ onChange, ...rest }: RadioGroupProps) {
	return <BaseRadioGroup<string> onValueChange={onChange} {...rest} />;
}
