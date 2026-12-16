import type { ComponentProps } from "react";
import { cn } from "#/kernel/utils";

export function ValueTrigger({
	className,
	type = "button",
	...props
}: ComponentProps<"button">) {
	return (
		<button
			className={cn("ui-value-trigger", className)}
			type={type}
			{...props}
		/>
	);
}

// 供 native-button.ts 识别为原生 <button> 触发器。
ValueTrigger.displayName = "ValueTrigger";
