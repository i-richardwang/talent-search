import { useState } from "react";
import { Button } from "#/components/ui/button";
import { FloatingPanel } from "#/components/ui/floating-panel";
import { Progress } from "#/components/ui/progress";
import { Tag } from "#/components/ui/tag";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

function Playground() {
	const [open, setOpen] = useState(false);
	const [collapsed, setCollapsed] = useState(false);
	return (
		<Stage
			footer={
				<>
					<span>固定在视口右下角，不阻断页面操作</span>
					<span>支持折叠与关闭</span>
				</>
			}
		>
			<Button onClick={() => setOpen((v) => !v)} type="fill">
				{open ? "隐藏浮动面板" : "打开浮动面板"}
			</Button>
			{open && (
				<FloatingPanel
					collapsed={collapsed}
					onClose={() => setOpen(false)}
					onToggleCollapse={() => setCollapsed((v) => !v)}
					title="正在上传简历（1/2）"
				>
					<div className="flex flex-col gap-2 py-1">
						<Progress aria-label="上传进度" max={2} value={1} />
						<div className="flex items-center justify-between text-xs">
							<span>周明远_简历.pdf</span>
							<Tag color="success" size="small">
								已排队
							</Tag>
						</div>
					</div>
				</FloatingPanel>
			)}
		</Stage>
	);
}

export function FloatingPanelPage() {
	return (
		<DocPage
			facts={["右下角非阻塞悬浮", "可折叠收起", "用于后台任务与上传队列"]}
			rules={{
				notes: [
					"用于后台上传、解析进度等不希望打断用户继续浏览页面的轻任务驻留。",
					"正在执行的任务隐藏关闭按钮，仅允许折叠收起。",
				],
				usage: `<FloatingPanel title="正在上传简历（1/2）" collapsed={collapsed} onToggleCollapse={toggle}>
  <Progress max={2} value={1} />
</FloatingPanel>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
			]}
		/>
	);
}
