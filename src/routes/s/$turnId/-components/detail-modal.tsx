import type { ReactNode } from "react";
import { DetailDrawer } from "#/components/detail-drawer";
import { ScrollArea } from "#/components/ui/scroll-area";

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
			<ScrollArea
				className="size-full min-h-0"
				viewportProps={{
					className: "data-has-overflow-y:overscroll-y-contain",
				}}
			>
				{children}
			</ScrollArea>
		</DetailDrawer>
	) : null;
}
