import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { NavHeaderTitle } from "#/components/ui/app-layout";
import { DraggablePanel } from "#/components/ui/draggable-panel";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useStoredWidth } from "../../../-lib/stored";
import { PaneHeader } from "./pane-header";

export const PANEL_WIDTH = {
	detail: { fallback: 480, max: 1280, min: 420 },
	thread: { fallback: 400, max: 560, min: 400 },
} as const;

const LIST_KEEP = 420;

/** 监听名单与右栏所在父容器宽度（经由 WorkspaceLayout 外层槽位向上两级），动态限制右栏最大宽度。 */
function useRoomyMax(bounds: { min: number; max: number }) {
	const ref = useRef<HTMLDivElement>(null);
	const [row, setRow] = useState<number | null>(null);
	useLayoutEffect(() => {
		const line = ref.current?.parentElement?.parentElement;
		if (!line) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setRow(entry.contentRect.width);
		});
		observer.observe(line);
		return () => observer.disconnect();
	}, []);
	const max =
		row === null
			? bounds.max
			: Math.max(bounds.min, Math.min(bounds.max, row - LIST_KEEP));
	return { max, ref };
}

export function SidePanel({
	detail,
	conversation,
}: {
	detail: ReactNode;
	conversation: ReactNode;
}) {
	const open = detail != null;
	const view = open ? "detail" : "thread";
	const { max, ref } = useRoomyMax(PANEL_WIDTH[view]);
	const bounds = { ...PANEL_WIDTH[view], max };
	const [width, setWidth] = useStoredWidth(`panel-width:${view}`, bounds);

	return (
		<div className="h-full" ref={ref}>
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
					<ScrollArea
						className="size-full min-h-0"
						viewportProps={{
							className: "data-has-overflow-y:overscroll-y-contain",
						}}
					>
						{detail}
					</ScrollArea>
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
