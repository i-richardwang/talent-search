import type { ReactNode } from "react";
import { ScrollArea } from "#/components/ui/scroll-area";
import type { useWorkspaceSize } from "../-lib/media";

export function WorkspaceLayout({
	size,
	header,
	notices,
	list,
	panel,
	detailModal,
}: {
	size: ReturnType<typeof useWorkspaceSize>;
	header: ReactNode;
	notices?: ReactNode;
	list: ReactNode;
	panel: ReactNode;
	detailModal: ReactNode;
}) {
	const { ref, wide } = size;
	return (
		<div ref={ref} className="flex min-h-0 flex-1">
			<div className="flex min-w-0 flex-1 flex-col">
				{header}
				<ScrollArea
					className="min-h-0 flex-1"
					viewportProps={{
						className: "data-has-overflow-y:overscroll-y-contain",
					}}
				>
					<main
						aria-label="搜索结果"
						className="w-full px-6 py-5"
						id="main"
						tabIndex={-1}
					>
						<div className="mb-4 flex flex-col gap-4 empty:hidden">
							{notices}
						</div>
						{list}
					</main>
				</ScrollArea>
			</div>
			{wide && panel ? (
				<div className="h-full shrink-0">{panel}</div>
			) : (
				detailModal
			)}
		</div>
	);
}
