import { Separator } from "@base-ui/react/separator";
import type { ReactNode } from "react";
import { cn } from "#/kernel/utils";

interface DividerProps
	extends Omit<Separator.Props, "className" | "orientation"> {
	className?: string;
	orientation?: "horizontal" | "vertical";
	dashed?: boolean;
	children?: ReactNode;
}

export function Divider({
	children,
	className,
	dashed = false,
	orientation = "horizontal",
	...props
}: DividerProps) {
	// ARIA separator 的子节点会被读屏视为装饰性内容，带文本时改用普通容器避免文本不可访问。
	if (orientation === "horizontal" && children != null)
		return (
			<div
				className={cn(
					"ui-divider ui-divider-horizontal ui-divider-with-text",
					className,
				)}
			>
				<span className="ui-divider-text">{children}</span>
			</div>
		);
	return (
		<Separator
			className={cn(
				"ui-divider",
				`ui-divider-${orientation}`,
				dashed && "ui-divider-dashed",
				className,
			)}
			orientation={orientation}
			{...props}
		/>
	);
}
