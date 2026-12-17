"use client";

import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import {
	defaultPortalContainer,
	placementMap,
	triggerRender,
	useFloatingLayer,
} from "#/components/ui/floating";
import { Hotkey } from "#/components/ui/hotkey";
import { cn } from "#/kernel/utils";

const OPEN_DELAY = 400;
const CLOSE_DELAY = 100;

export interface TooltipProps {
	children: ReactElement;
	className?: string;
	hotkey?: string;
	placement?: "top" | "bottom";
	title?: ReactNode;
}

export function Tooltip({
	children,
	title,
	className,
	hotkey,
	placement = "top",
}: TooltipProps) {
	const floatingLayer = useFloatingLayer();

	if (title == null && !hotkey) return children;

	const child = children as ReactElement<Record<string, unknown>>;
	// 子元素已是弹层触发器时沿用其 id，避免覆写原有 aria 关联。
	const popupTriggerId =
		child.props["aria-haspopup"] !== undefined &&
		typeof child.props.id === "string"
			? child.props.id
			: undefined;
	const { align, side } = placementMap[placement];

	return (
		<BaseTooltip.Root>
			<BaseTooltip.Trigger
				closeDelay={CLOSE_DELAY}
				delay={OPEN_DELAY}
				id={popupTriggerId}
				render={triggerRender(children)}
			/>
			<BaseTooltip.Portal container={floatingLayer ?? defaultPortalContainer()}>
				<BaseTooltip.Positioner
					align={align}
					className="ui-tooltip-positioner"
					data-placement={placement}
					side={side}
					sideOffset={6}
				>
					<BaseTooltip.Popup className={cn("ui-tooltip-popup", className)}>
						<BaseTooltip.Viewport className="ui-tooltip-viewport">
							{title}
							{hotkey ? <Hotkey compact keys={hotkey} /> : null}
						</BaseTooltip.Viewport>
					</BaseTooltip.Popup>
				</BaseTooltip.Positioner>
			</BaseTooltip.Portal>
		</BaseTooltip.Root>
	);
}
