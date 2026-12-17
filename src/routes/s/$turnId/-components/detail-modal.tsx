import type { ReactNode } from "react";
import { DetailDrawer } from "#/components/detail-drawer";
export function DetailModal({
	open,
	onClose,
	children,
}: {
	open: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	return open ? (
		<DetailDrawer embedded title="人员详情" close={onClose}>
			{children}
		</DetailDrawer>
	) : null;
}
