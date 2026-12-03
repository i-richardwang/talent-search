import { type ReactNode, useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	TaskDock,
	TaskDockItem,
	type TaskDockStatus,
} from "#/components/ui/task-dock";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

type Upload = { name: string; state: "uploading" | "done" | "error" };

const FILES = [
	"周明远_简历.pdf",
	"林若溪_简历.pdf",
	"高嘉树_简历.pdf",
] as const;

/** 停靠用 fixed 定位；套一层 transform 的框，示例里它就停在框的右下角。 */
function Frame({ children }: { children: ReactNode }) {
	return (
		<div className="relative h-72 w-full transform-gpu overflow-hidden rounded-lg bg-canvas">
			{children}
		</div>
	);
}

function Dock({
	onDismiss = () => {},
	uploads,
}: {
	onDismiss?: () => void;
	uploads: Upload[];
}) {
	const uploading = uploads.filter((one) => one.state === "uploading").length;
	const done = uploads.filter((one) => one.state === "done").length;
	const failed = uploads.filter((one) => one.state === "error").length;
	const status: TaskDockStatus =
		uploading > 0 ? "running" : failed > 0 ? "error" : "success";
	return (
		<TaskDock
			action={
				<Button size="small" type="text">
					查看导入队列
				</Button>
			}
			aria-label="简历上传"
			description={uploading > 0 ? `${done}/${uploads.length}` : undefined}
			onDismiss={onDismiss}
			status={status}
			title={
				{
					error: "有简历没有传上",
					running: "正在上传简历",
					success: "简历已上传",
				}[status]
			}
		>
			{uploads.map((one) => (
				<TaskDockItem
					detail={
						one.state === "uploading"
							? "上传中"
							: one.state === "done"
								? "已进入导入队列"
								: "文件不是 PDF"
					}
					error={one.state === "error"}
					key={one.name}
					title={one.name}
				/>
			))}
		</TaskDock>
	);
}

/** 点一下开始传三份，一秒传完一份，最后一份失败。 */
function Playground() {
	const [uploads, setUploads] = useState<Upload[]>([]);
	const next = uploads.findIndex((one) => one.state === "uploading");
	useEffect(() => {
		if (next < 0) return;
		const timer = setTimeout(
			() =>
				setUploads((current) =>
					current.map((one, index) =>
						index === next
							? { ...one, state: index === FILES.length - 1 ? "error" : "done" }
							: one,
					),
				),
			1000,
		);
		return () => clearTimeout(timer);
	}, [next]);
	return (
		<Stage
			footer={
				<>
					<span>停在右下角，不挡页面</span>
					<span>点头部收起</span>
					<span>传完才能关</span>
				</>
			}
		>
			<Frame>
				<div className="flex h-full items-start justify-start p-6">
					<Button
						disabled={next >= 0}
						onClick={() =>
							setUploads(FILES.map((name) => ({ name, state: "uploading" })))
						}
						type="fill"
					>
						上传三份简历
					</Button>
				</div>
				{uploads.length > 0 && (
					<Dock onDismiss={() => setUploads([])} uploads={uploads} />
				)}
			</Frame>
		</Stage>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="头部写正在上传和传完几份；右边是去导入队列的文字按钮和收起箭头，传完之前不能关。"
				title="正在上传"
			>
				<Frame>
					<Dock
						uploads={[
							{ name: FILES[0], state: "done" },
							{ name: FILES[1], state: "uploading" },
							{ name: FILES[2], state: "uploading" },
						]}
					/>
				</Frame>
			</Example>
			<Example
				description="有一份没传上：头部换成警示图标，那一行的小字写原因；传完了多一个关闭。"
				title="有失败"
			>
				<Frame>
					<Dock
						uploads={[
							{ name: FILES[0], state: "done" },
							{ name: FILES[1], state: "done" },
							{ name: FILES[2], state: "error" },
						]}
					/>
				</Frame>
			</Example>
		</ExampleGrid>
	);
}

export function TaskDockPage() {
	return (
		<DocPage
			facts={["右下角 24px、340px 宽", "不抢焦点、不挡页面", "点头部收起"]}
			rules={{
				notes: [
					"照 lobehub 的 TaskDock：后台跑着的事停在右下角，人照常在页面上做别的。",
					"它是一块状态区，不是对话框：出现时焦点不动，Esc 不关它；头部的状态句随进度朗读。",
					"头部一句话说这批任务现在怎样，进行中时后面跟传完几份；下面一行一件，小字说到哪一步，出错写原因、用红字。",
					"进行中只能收起；全部做完才出现关闭。",
					"头部右侧可放一个文字按钮，去处理这批任务的地方。",
				],
				usage: `<TaskDock aria-label="简历上传" status="running" title="正在上传简历" description="1/3" onDismiss={clear}>
  <TaskDockItem title="周明远_简历.pdf" detail="已进入导入队列" />
</TaskDock>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
