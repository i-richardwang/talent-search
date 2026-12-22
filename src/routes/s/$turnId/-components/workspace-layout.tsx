import type { ReactNode } from "react";
import { NavHeaderTitle, WorkspaceSplit } from "#/components/ui/app-layout";
import { ScrollArea } from "#/components/ui/scroll-area";
import { usePaneSize } from "../-lib/pane-size";
import { PaneHeader } from "./pane-header";

/** 搜索工作台：左边名单，右边是打开的人；没有打开人时右边是对话。 */
export function WorkspaceLayout({
	header,
	notices,
	list,
	detail,
	conversation,
}: {
	header: ReactNode;
	notices?: ReactNode;
	list: ReactNode;
	detail: ReactNode;
	conversation: ReactNode;
}) {
	const size = usePaneSize(detail ? "detail" : "thread");
	return (
		<WorkspaceSplit
			aside={
				conversation && (
					<>
						<PaneHeader title={<NavHeaderTitle as="h2">对话</NavHeaderTitle>} />
						<div className="min-h-0 flex-1">{conversation}</div>
					</>
				)
			}
			detail={detail}
			label={detail ? "人员详情" : "对话"}
			size={size}
		>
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
					<div className="mb-4 flex flex-col gap-4 empty:hidden">{notices}</div>
					{list}
				</main>
			</ScrollArea>
		</WorkspaceSplit>
	);
}
