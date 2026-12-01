"use client";

import { Radio as BaseRadio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { CheckIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/lib/utils";
import { Icon } from "./icon";

/* `Radio` 只能放在 `RadioGroup` 里；组只持有取值与禁用态，不带布局，选项由调用处自己排。 */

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
				<BaseRadio.Indicator className={row ? "flex" : "ui-radio-indicator"}>
					{row && <Icon icon={CheckIcon} size={14} />}
				</BaseRadio.Indicator>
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
