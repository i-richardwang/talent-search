"use client";

import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#/kernel/utils";

interface ScrollAreaProps
	extends Pick<
		ComponentProps<typeof BaseScrollArea.Root>,
		"overflowEdgeThreshold"
	> {
	children?: ReactNode;
	className?: string;
	scrollFade?: boolean;
	contentClassName?: string;
	viewportProps?: Pick<
		ComponentProps<typeof BaseScrollArea.Viewport>,
		"className" | "ref"
	>;
}

export function ScrollArea({
	children,
	className,
	contentClassName,
	overflowEdgeThreshold,
	scrollFade = false,
	viewportProps,
}: ScrollAreaProps) {
	return (
		<BaseScrollArea.Root
			className={cn("ui-scroll-area", className)}
			overflowEdgeThreshold={overflowEdgeThreshold}
		>
			<BaseScrollArea.Viewport
				{...viewportProps}
				className={cn(
					"ui-scroll-area-viewport",
					scrollFade && "ui-scroll-area-viewport-fade",
					viewportProps?.className,
				)}
			>
				{/* 覆盖 Base UI 默认的 min-width: fit-content，防止 <pre> 等不可折行内容撑破父容器。 */}
				<BaseScrollArea.Content
					className={contentClassName}
					style={{ minWidth: 0 }}
				>
					{children}
				</BaseScrollArea.Content>
			</BaseScrollArea.Viewport>
			<BaseScrollArea.Scrollbar className="ui-scroll-area-scrollbar">
				<BaseScrollArea.Thumb className="ui-scroll-area-thumb" />
			</BaseScrollArea.Scrollbar>
		</BaseScrollArea.Root>
	);
}
