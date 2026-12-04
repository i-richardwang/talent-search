"use client";

import {
	Popover as BasePopover,
	type PopoverPopupProps as BasePopoverPopupProps,
} from "@base-ui/react/popover";
import {
	type ReactElement,
	type ReactNode,
	useCallback,
	useState,
} from "react";
import {
	defaultPortalContainer,
	FloatingLayerContext,
	type Placement,
	placementMap,
	triggerRender,
} from "#/components/ui/floating";
import { resolveNativeButton } from "#/components/ui/native-button";

type PopoverTrigger = "hover" | "click";

interface PopoverProps {
	children: ReactElement;
	content: ReactNode;
	nativeButton?: boolean;
	onOpenChange?: (open: boolean) => void;
	open?: boolean;
	placement?: Placement;
	popupProps?: Pick<BasePopoverPopupProps, "aria-label">;
	trigger?: PopoverTrigger;
	width?: number;
}

const HOVER_DELAY = 100;

export function Popover({
	children,
	content,
	trigger = "hover",
	placement = "top",
	open,
	onOpenChange,
	nativeButton,
	popupProps,
	width,
}: PopoverProps) {
	const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
	const [positionerNode, setPositionerNode] = useState<HTMLDivElement | null>(
		null,
	);
	const openOnHover = trigger === "hover";

	// Base UI 的 Popover.Trigger 默认绑定点击；hover 模式下需取消 trigger-press，避免点击后被固定打开。
	const handleOpenChange = useCallback(
		(
			nextOpen: boolean,
			eventDetails: { cancel: () => void; reason: string },
		) => {
			if (openOnHover && nextOpen && eventDetails.reason === "trigger-press") {
				eventDetails.cancel();
				return;
			}
			onOpenChange?.(nextOpen);
			if (open === undefined) setUncontrolledOpen(nextOpen);
		},
		[onOpenChange, open, openOnHover],
	);

	const { align, side } = placementMap[placement];

	return (
		<BasePopover.Root
			onOpenChange={handleOpenChange}
			open={open ?? uncontrolledOpen}
		>
			<BasePopover.Trigger
				closeDelay={HOVER_DELAY}
				delay={HOVER_DELAY}
				nativeButton={resolveNativeButton(children, nativeButton)}
				openOnHover={openOnHover}
				render={triggerRender(children)}
			/>
			<BasePopover.Portal container={defaultPortalContainer()}>
				<BasePopover.Positioner
					align={align}
					className="ui-popover-positioner"
					data-placement={placement}
					ref={setPositionerNode}
					side={side}
					sideOffset={6}
				>
					<FloatingLayerContext value={positionerNode}>
						<BasePopover.Popup
							{...popupProps}
							className="ui-popover-popup"
							style={{ width }}
						>
							<BasePopover.Viewport className="ui-popover-viewport">
								{content}
							</BasePopover.Viewport>
						</BasePopover.Popup>
					</FloatingLayerContext>
				</BasePopover.Positioner>
			</BasePopover.Portal>
		</BasePopover.Root>
	);
}
