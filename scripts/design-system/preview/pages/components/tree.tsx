import { useState } from "react";
import { Tree, type TreeNodeData } from "#/components/ui/tree";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

const SAMPLE_NODES: TreeNodeData[] = [
	{
		key: "系统架构",
		label: "系统架构",
		extra: "128 人",
		children: [
			{ key: "分布式存储", label: "分布式存储", extra: "42 人" },
			{ key: "高并发调度", label: "高并发调度", extra: "36 人" },
		],
	},
	{
		key: "机器学习",
		label: "机器学习",
		extra: "95 人",
		children: [{ key: "推理优化", label: "推理优化", extra: "24 人" }],
	},
];

function Playground() {
	const [selected, setSelected] = useState("分布式存储");
	const [expanded, setExpanded] = useState<Set<string>>(
		() => new Set(["系统架构"]),
	);
	return (
		<Stage
			footer={
				<>
					<span>层级参考线与平滑旋转箭头</span>
					<span>支持键盘左右键展开与收起</span>
				</>
			}
		>
			<div className="w-full max-w-md">
				<Tree
					aria-label="技能层级示例"
					expandedKeys={expanded}
					nodes={SAMPLE_NODES}
					onSelect={setSelected}
					onToggle={(key) =>
						setExpanded((prev) => {
							const next = new Set(prev);
							if (next.has(key)) next.delete(key);
							else next.add(key);
							return next;
						})
					}
					selectedKey={selected}
				/>
			</div>
		</Stage>
	);
}

export function TreePage() {
	return (
		<DocPage
			facts={["垂直缩进参考线", "箭头平滑旋转", "整行选中态"]}
			rules={{
				notes: [
					"用于展示技能词典宽细归属等具有清晰上下位关系的数据。",
					"右侧 extra 槽位放人数或次要计数，保持主名称清晰可扫。",
				],
				usage: `<Tree
  nodes={nodes}
  selectedKey={selected}
  expandedKeys={expanded}
  onSelect={setSelected}
  onToggle={toggle}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
			]}
		/>
	);
}
