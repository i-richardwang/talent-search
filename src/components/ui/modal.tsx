"use client";

import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Button } from "#/components/ui/button";
import {
	DialogPresenceBackdrop,
	DialogPresenceRoot,
	useDialogPresence,
} from "#/components/ui/dialog-presence";
import { defaultPortalContainer } from "#/components/ui/floating";
import { panelTransition } from "#/components/ui/motion-token";
import { cn } from "#/kernel/utils";

const modalMotionConfig = () => ({
	animate: { opacity: 1, scale: 1 },
	exit: {
		opacity: 0,
		scale: 0.98,
		transition: panelTransition("modal", "exit"),
	},
	initial: { opacity: 0, scale: 0.97 },
	transition: panelTransition("modal", "enter"),
});

export const ModalRoot = DialogPresenceRoot;

export function ModalPortal({ children }: { children: ReactNode }) {
	return (
		<Dialog.Portal container={defaultPortalContainer()}>
			{children}
		</Dialog.Portal>
	);
}

export function ModalBackdrop() {
	return <DialogPresenceBackdrop className="ui-modal-backdrop" />;
}

export type ModalWidth = 420 | 480 | 640;

export function ModalPopup({
	children,
	width,
}: {
	children: ReactNode;
	width?: ModalWidth;
}) {
	const { onExitComplete, open } = useDialogPresence();
	return (
		<Dialog.Popup className="ui-modal-popup">
			<AnimatePresence onExitComplete={onExitComplete}>
				{open ? (
					<motion.div
						{...modalMotionConfig()}
						className="ui-modal-popup-inner"
						key="modal-popup-panel"
						style={{ maxWidth: width }}
					>
						{children}
					</motion.div>
				) : null}
			</AnimatePresence>
		</Dialog.Popup>
	);
}

export function ModalTitle({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<Dialog.Title className={cn("ui-modal-title", className)}>
			{children}
		</Dialog.Title>
	);
}

export function ModalBody({
	children,
	className,
	padded = true,
}: {
	children: ReactNode;
	className?: string;
	padded?: boolean;
}) {
	return (
		<div
			className={cn(
				"ui-modal-body",
				padded && "ui-modal-body-padded",
				className,
			)}
		>
			{children}
		</div>
	);
}

export function ModalFooter({
	children,
	className,
	bordered,
}: {
	children: ReactNode;
	className?: string;
	bordered?: boolean;
}) {
	return (
		<div
			className={cn(
				"ui-modal-footer",
				bordered && "ui-modal-footer-bordered",
				className,
			)}
		>
			{children}
		</div>
	);
}

function ModalClose({ disabled }: { disabled?: boolean }) {
	return (
		<Dialog.Close
			aria-label="关闭"
			className="ui-modal-close"
			disabled={disabled}
		>
			<X size={16} />
		</Dialog.Close>
	);
}

interface ModalProps {
	afterClose?: () => void;
	children: ReactNode;
	closable?: boolean;
	onCancel: () => void;
	open: boolean;
	title: ReactNode;
	width?: ModalWidth;
}

export function Modal({
	open,
	title,
	children,
	onCancel,
	closable = true,
	width,
	afterClose,
}: ModalProps) {
	return (
		<ModalRoot
			onExitComplete={afterClose}
			onOpenChange={(nextOpen) => {
				if (open && !nextOpen && closable) onCancel();
			}}
			open={open}
		>
			<ModalPortal>
				<ModalBackdrop />
				<ModalPopup width={width}>
					<div className="ui-modal-header">
						<ModalTitle>{title}</ModalTitle>
						<ModalClose disabled={!closable} />
					</div>
					{children}
				</ModalPopup>
			</ModalPortal>
		</ModalRoot>
	);
}

interface ConfirmConfig {
	title: ReactNode;
	content?: ReactNode;
	okText?: ReactNode;
	onCancel?: () => void;
	/** 返回 Promise 时显示加载态；resolve 后关闭，reject 时保持弹窗打开并由调用方提示错误。 */
	onOk?: () => void | Promise<void>;
}

interface ConfirmEntry {
	config: ConfirmConfig;
	id: number;
	open: boolean;
}

// 关闭时先将 open 置为 false，待退场动画结束后再从栈中移除。
let confirmStack: ConfirmEntry[] = [];
let confirmSeed = 0;
const confirmListeners = new Set<() => void>();

function setConfirmStack(next: ConfirmEntry[]) {
	confirmStack = next;
	for (const listener of confirmListeners) listener();
}

const subscribeConfirms = (listener: () => void) => {
	confirmListeners.add(listener);
	return () => {
		confirmListeners.delete(listener);
	};
};

const NO_CONFIRMS: ConfirmEntry[] = [];

const closeConfirm = (id: number) =>
	setConfirmStack(
		confirmStack.map((entry) =>
			entry.id === id ? { ...entry, open: false } : entry,
		),
	);

export function confirmModal(config: ConfirmConfig) {
	const id = confirmSeed++;
	setConfirmStack([...confirmStack, { config, id, open: true }]);
}

function ConfirmDialog({ entry }: { entry: ConfirmEntry }) {
	const { config, id, open } = entry;
	const [loading, setLoading] = useState(false);
	const cancel = () => {
		closeConfirm(id);
		config.onCancel?.();
	};
	const ok = async () => {
		if (config.onOk) {
			setLoading(true);
			try {
				await config.onOk();
			} catch {
				setLoading(false);
				return;
			}
		}
		closeConfirm(id);
	};
	return (
		<Modal
			afterClose={() =>
				setConfirmStack(confirmStack.filter((item) => item.id !== id))
			}
			closable={!loading}
			onCancel={cancel}
			open={open}
			title={config.title}
			width={420}
		>
			{config.content && (
				<ModalBody className="ui-modal-confirm-body">
					{config.content}
				</ModalBody>
			)}
			<ModalFooter>
				<Button disabled={loading} onClick={cancel}>
					取消
				</Button>
				<Button
					danger
					loading={loading}
					onClick={() => void ok()}
					type="primary"
				>
					{config.okText ?? "确定"}
				</Button>
			</ModalFooter>
		</Modal>
	);
}

export function ModalHost() {
	const stack = useSyncExternalStore(
		subscribeConfirms,
		() => confirmStack,
		() => NO_CONFIRMS,
	);
	return stack.map((entry) => <ConfirmDialog entry={entry} key={entry.id} />);
}
