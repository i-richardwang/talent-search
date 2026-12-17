"use client";

import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { AnimatePresence, type MotionProps, motion } from "motion/react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import {
	DialogPresenceBackdrop,
	DialogPresenceRoot,
	useDialogPresence,
} from "#/components/ui/dialog-presence";
import { defaultPortalContainer } from "#/components/ui/floating";
import { panelTransition } from "#/components/ui/motion-token";
import { cn } from "#/kernel/utils";

type DrawerPlacement = "left" | "right";

const offscreen: Record<DrawerPlacement, { x: string }> = {
	left: { x: "-100%" },
	right: { x: "100%" },
};

const drawerMotionConfig = (placement: DrawerPlacement): MotionProps => ({
	animate: { x: 0 },
	exit: {
		...offscreen[placement],
		transition: panelTransition("drawer", "exit"),
	},
	initial: offscreen[placement],
	transition: panelTransition("drawer", "enter"),
});

export const DrawerRoot = DialogPresenceRoot;

export function DrawerPortal({
	children,
	container,
}: {
	children: ReactNode;
	container?: HTMLElement | null;
}) {
	return (
		<Dialog.Portal container={container ?? defaultPortalContainer()}>
			{children}
		</Dialog.Portal>
	);
}

export function DrawerBackdrop() {
	return <DialogPresenceBackdrop className="ui-drawer-backdrop" />;
}

export function DrawerPopup({
	children,
	contained = false,
	panelClassName,
	placement: placementProp = "right",
	width: widthProp,
}: {
	children: ReactNode;
	contained?: boolean;
	panelClassName?: string;
	placement?: DrawerPlacement;
	width: string;
}) {
	const { onExitComplete, open } = useDialogPresence();
	const popupRef = useRef<HTMLDivElement>(null);

	// 退场期间冻结 placement 与 width，避免关闭同时变更方向导致面板先跳边再退场。
	const [geometry, setGeometry] = useState({
		placement: placementProp,
		width: widthProp,
	});
	if (
		open &&
		(geometry.placement !== placementProp || geometry.width !== widthProp)
	)
		setGeometry({ placement: placementProp, width: widthProp });
	const { placement, width } = geometry;

	return (
		<Dialog.Popup
			className={cn(
				"ui-drawer-popup",
				`ui-drawer-popup-${placement}`,
				contained && "ui-drawer-popup-contained",
			)}
			initialFocus={popupRef}
			ref={popupRef}
			style={{ width }}
			tabIndex={-1}
		>
			<AnimatePresence onExitComplete={onExitComplete}>
				{open ? (
					<motion.div
						{...drawerMotionConfig(placement)}
						className={cn(
							"ui-drawer-panel",
							`ui-drawer-panel-${placement}`,
							panelClassName,
						)}
						key="drawer-popup-panel"
					>
						{children}
					</motion.div>
				) : null}
			</AnimatePresence>
		</Dialog.Popup>
	);
}

export function DrawerTitle({
	children,
	render,
}: {
	children: ReactNode;
	render?: ReactElement;
}) {
	return (
		<Dialog.Title
			className={render ? undefined : "ui-drawer-title"}
			render={render}
		>
			{children}
		</Dialog.Title>
	);
}

function DrawerClose() {
	return (
		<Dialog.Close aria-label="关闭" className="ui-drawer-close">
			<X size={16} />
		</Dialog.Close>
	);
}

interface DrawerProps {
	container?: HTMLElement | null;
	embedded?: boolean;
	afterClose?: () => void;
	children: ReactNode;
	extra?: ReactNode;
	onClose: () => void;
	open: boolean;
	title: ReactNode;
	width?: string;
}

export function Drawer({
	open,
	width = "var(--container-detail)",
	container,
	embedded,
	title,
	extra,
	afterClose,
	onClose,
	children,
}: DrawerProps) {
	return (
		<DrawerRoot
			modal={!container}
			onExitComplete={afterClose}
			onOpenChange={(nextOpen, details) => {
				if (container && details.reason === "outside-press") return;
				if (open && !nextOpen) onClose();
			}}
			open={open}
		>
			<DrawerPortal container={container}>
				{!container && <DrawerBackdrop />}
				<DrawerPopup
					contained={Boolean(container)}
					width={container ? `min(${width}, 100%)` : width}
				>
					{embedded ? (
						<>
							<span className="sr-only">
								<DrawerTitle>{title}</DrawerTitle>
							</span>
							<div className="min-h-0 flex-1 overflow-auto">{children}</div>
						</>
					) : (
						<>
							<div className="ui-drawer-header">
								<DrawerTitle>{title}</DrawerTitle>
								<div className="ui-drawer-extra">
									{extra}
									<DrawerClose />
								</div>
							</div>
							<div className="ui-drawer-content">
								<div className="ui-drawer-body-content">{children}</div>
							</div>
						</>
					)}
				</DrawerPopup>
			</DrawerPortal>
		</DrawerRoot>
	);
}
