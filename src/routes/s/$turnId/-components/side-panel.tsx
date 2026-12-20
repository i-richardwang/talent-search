import type { ReactNode } from "react";
import {
	ContentDetailContext,
	NavHeaderTitle,
} from "#/components/ui/app-layout";
import { DraggablePanel } from "#/components/ui/draggable-panel";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useStoredWidth } from "../../../-lib/stored";
import { PaneHeader } from "./pane-header";

export const PANEL_WIDTH = {
	detail: { fallback: 480, max: 1280, min: 420 },
	thread: { fallback: 400, max: 560, min: 400 },
} as const;

const LIST_KEEP = 420;

export function SidePanel({
	detail,
	workspaceWidth,
	conversation,
}: {
	detail: ReactNode;
	workspaceWidth?: number | null;
	conversation: ReactNode;
}) {
	const open = detail != null;
	const view = open ? "detail" : "thread";
	const { min, max: limit } = PANEL_WIDTH[view];
	const max =
		workspaceWidth == null
			? limit
			: Math.max(min, Math.min(limit, workspaceWidth - LIST_KEEP));
	const bounds = { ...PANEL_WIDTH[view], max };
	const [width, setWidth] = useStoredWidth(`panel-width:${view}`, bounds);

	return (
		<div className="h-full">
			<DraggablePanel
				aria-label={open ? "人员详情" : "对话"}
				className="h-full bg-container"
				classNames={{ content: "overflow-hidden" }}
				defaultSize={bounds.fallback}
				expand={open || conversation != null}
				maxWidth={bounds.max}
				minWidth={bounds.min}
				onSizeChange={setWidth}
				showHandleWideArea={false}
				size={width}
			>
				{open ? (
					<ContentDetailContext value={null}>
						<ScrollArea
							className="size-full min-h-0"
							viewportProps={{
								className: "data-has-overflow-y:overscroll-y-contain",
							}}
						>
							{detail}
						</ScrollArea>
					</ContentDetailContext>
				) : (
					conversation && (
						<>
							<PaneHeader
								title={<NavHeaderTitle as="h2">对话</NavHeaderTitle>}
							/>
							<div className="min-h-0 flex-1">{conversation}</div>
						</>
					)
				)}
			</DraggablePanel>
		</div>
	);
}
