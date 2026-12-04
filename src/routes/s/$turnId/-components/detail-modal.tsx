import type { ReactNode } from "react";
import {
	ModalBackdrop,
	ModalBody,
	ModalPopup,
	ModalPortal,
	ModalRoot,
	ModalTitle,
} from "#/components/ui/modal";

export function DetailModal({
	open,
	onClose,
	children,
}: {
	open: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	return (
		<ModalRoot
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			open={open}
		>
			<ModalPortal>
				<ModalBackdrop />
				<ModalPopup width={640}>
					<ModalTitle className="sr-only">人员详情</ModalTitle>
					<ModalBody padded={false}>{children}</ModalBody>
				</ModalPopup>
			</ModalPortal>
		</ModalRoot>
	);
}
