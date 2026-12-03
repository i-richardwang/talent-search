import type { ComponentProps } from "react";
import { cn } from "#/lib/utils";

/*
 * 点一下就能改的那个取值：名单一格里的意向、阶段、跟进人、日期。平时就是取值本身的画法，
 * 悬停和打开时铺一层底，告诉人这里能点。左右的内边距用负外边距抵掉，字和不能点的那一格对齐。
 * 放进 `DropdownMenuTrigger` 当菜单的触发器；`DatePicker` 的 `text` 也画成它。
 */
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

/** 浮层触发器按它认出这是原生 `<button>`（见 `native-button.ts`）。 */
ValueTrigger.displayName = "ValueTrigger";
