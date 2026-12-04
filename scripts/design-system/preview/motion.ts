import { useEffect, useRef } from "react";
import { listenToShell } from "../shared/protocol";

/** 监听外壳的动效控制指令；返回的回调须传给弹层的 `afterClose`，以便重播时等退场动画结束再重新打开。 */
export function useMotionCommands(
	open: boolean,
	setOpen: (open: boolean) => void,
): () => void {
	const current = useRef({ open, setOpen });
	current.current = { open, setOpen };
	const reopen = useRef(false);

	useEffect(
		() =>
			listenToShell((message) => {
				if (message.type !== "design-system:motion") return;
				const { open, setOpen } = current.current;
				reopen.current = false;
				if (message.action === "open") setOpen(true);
				else if (message.action === "close") setOpen(false);
				else if (!open) setOpen(true);
				else {
					reopen.current = true;
					setOpen(false);
				}
			}),
		[],
	);

	return useRef(() => {
		if (!reopen.current) return;
		reopen.current = false;
		current.current.setOpen(true);
	}).current;
}
