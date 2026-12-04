import type { ReactNode } from "react";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useIsWide } from "../-lib/media";

/** 宽窄布局由 useIsWide 互斥挂载；右栏槽位加 max-xl:hidden 防止水合前在窄屏闪现。 */
export function WorkspaceLayout({
	header,
	notices,
	list,
	panel,
	detailModal,
}: {
	header: ReactNode;
	notices?: ReactNode;
	list: ReactNode;
	panel: ReactNode;
	detailModal: ReactNode;
}) {
	const wide = useIsWide();
	return (
		<div className="flex min-h-0 flex-1">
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
			{wide ? <div className="h-full max-xl:hidden">{panel}</div> : detailModal}
		</div>
	);
}
