"use client";

import { Dialog } from "@base-ui/react/dialog";
import { motion } from "motion/react";
import {
	createContext,
	use,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { backdropTransition } from "#/components/ui/motion-token";

// 关闭时保持 Base UI Dialog 挂载至 motion 退场动画结束（onExitComplete），避免提前卸载打断动画。

interface DialogPresence {
	onExitComplete: () => void;
	open: boolean;
}

const DialogPresenceContext = createContext<DialogPresence>({
	onExitComplete: () => undefined,
	open: false,
});

export const useDialogPresence = () => use(DialogPresenceContext);

type DialogPresenceRootProps = Pick<
	Dialog.Root.Props,
	"children" | "modal" | "onOpenChange"
> & {
	onExitComplete?: () => void;
	open: boolean;
};

export function DialogPresenceRoot({
	open,
	children,
	modal = true,
	onExitComplete: onExitCompleteProp,
	onOpenChange,
}: DialogPresenceRootProps) {
	const [isPresent, setIsPresent] = useState(open);

	useEffect(() => {
		if (open) setIsPresent(true);
	}, [open]);

	const onExitComplete = useCallback(() => {
		setIsPresent(false);
		onExitCompleteProp?.();
	}, [onExitCompleteProp]);

	const presence = useMemo(
		() => ({ onExitComplete, open }),
		[onExitComplete, open],
	);

	if (!isPresent) return null;

	return (
		<DialogPresenceContext value={presence}>
			<Dialog.Root modal={modal} onOpenChange={onOpenChange} open>
				{children}
			</Dialog.Root>
		</DialogPresenceContext>
	);
}

export function DialogPresenceBackdrop({ className }: { className: string }) {
	const { open } = useDialogPresence();
	return (
		<Dialog.Backdrop
			className={className}
			render={
				<motion.div
					animate={{ opacity: open ? 1 : 0 }}
					initial={{ opacity: 0 }}
					transition={backdropTransition()}
				/>
			}
		/>
	);
}
