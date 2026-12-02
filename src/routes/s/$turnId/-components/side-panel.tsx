import { SendHorizontalIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { NavHeaderTitle } from "#/components/ui/app-layout";
import { DraggablePanel } from "#/components/ui/draggable-panel";
import { Input } from "#/components/ui/input";
import { ScrollArea } from "#/components/ui/scroll-area";
import { useStoredWidth } from "../../../-lib/stored";
import { PaneHeader } from "./pane-header";

/**
 * 右栏两样内容各记各的宽（px）：拖宽了人的详情，下次回到线程还是线程自己的宽。
 * 线程是一列对话，最宽 560，再宽就不像对话了；详情最宽 1280。
 */
export const PANEL_WIDTH = {
	detail: { fallback: 480, max: 1280, min: 420 },
	thread: { fallback: 400, max: 560, min: 400 },
} as const;

/**
 * 右栏再宽也要给名单留下的宽（px）：420 放得下名单一行的姓名、部门岗位和一条命中，
 * 再窄名单就只剩姓名，和详情对照不起来。
 */
const LIST_KEEP = 420;

/**
 * 右栏能拖到多宽：那一行（名单一栏加右栏）的宽减去给名单留的，不超过这一样内容自己的
 * 上限，也不低于下限。右栏外面包一层量宽用的 div，挂在 `WorkspaceLayout` 给它的
 * 一格里，那一格的父元素就是名单和右栏并排的那一行；量它，导航栏拖宽、收起和窗口变化都跟得上。
 */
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

/**
 * 宽屏的右栏：对话的链上常驻线程，点开一个人时展示详情，底部保留轻量追问条，
 * 看人发现偏差时可直接向 AI 补充或收窄条件而不必先关掉详情。
 */
export function SidePanel({
	detail,
	conversation,
	onQuickFollowUp,
	quickFollowUpDisabled = false,
}: {
	/** 开着的那个人的详情；没开时是 `null` */
	detail: ReactNode;
	/** 对话线程；关键词的链没有 */
	conversation: ReactNode;
	/** 查看候选人详情时直接补充一句搜索要求的回调 */
	onQuickFollowUp?: (text: string) => boolean | Promise<boolean>;
	quickFollowUpDisabled?: boolean;
}) {
	const open = detail != null;
	const view = open ? "detail" : "thread";
	const { max, ref } = useRoomyMax(PANEL_WIDTH[view]);
	const bounds = { ...PANEL_WIDTH[view], max };
	const [width, setWidth] = useStoredWidth(`panel-width:${view}`, bounds);
	const [followUp, setFollowUp] = useState("");
	const [sending, setSending] = useState(false);

	async function submitFollowUp() {
		const text = followUp.trim();
		if (!text || !onQuickFollowUp || sending || quickFollowUpDisabled) return;
		setSending(true);
		try {
			const ok = await onQuickFollowUp(text);
			if (ok) setFollowUp("");
		} finally {
			setSending(false);
		}
	}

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
					<div className="flex size-full min-h-0 flex-col">
						<ScrollArea
							className="min-h-0 flex-1"
							viewportProps={{
								className: "data-has-overflow-y:overscroll-y-contain",
							}}
						>
							{detail}
						</ScrollArea>
						{onQuickFollowUp && (
							<form
								className="shrink-0 border-border-secondary border-t px-4 py-3"
								onSubmit={(e) => {
									e.preventDefault();
									void submitFollowUp();
								}}
							>
								<Input
									aria-label="继续向 AI 补充或调整搜索条件"
									disabled={sending || quickFollowUpDisabled}
									onChange={(e) => setFollowUp(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter" && e.nativeEvent.isComposing) {
											e.preventDefault();
										}
									}}
									placeholder="边看边调：补充要求或排除条件，回车发送…"
									size="middle"
									suffix={
										<ActionIcon
											disabled={
												!followUp.trim() || sending || quickFollowUpDisabled
											}
											icon={SendHorizontalIcon}
											onClick={() => void submitFollowUp()}
											size="small"
											title="发送补充要求"
										/>
									}
									value={followUp}
									variant="filled"
								/>
							</form>
						)}
					</div>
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
