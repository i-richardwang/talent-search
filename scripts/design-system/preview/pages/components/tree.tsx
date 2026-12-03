import { useState } from "react";
import { Checkbox } from "#/components/ui/checkbox";
import { Tree, type TreeDataNode } from "#/components/ui/tree";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

const SKILLS: TreeDataNode[] = [
	{
		key: "系统架构",
		title: "系统架构",
		children: [
			{
				key: "分布式存储",
				title: "分布式存储",
				children: [
					{ key: "对象存储", title: "对象存储" },
					{ key: "分布式事务", title: "分布式事务" },
				],
			},
			{ key: "高并发调度", title: "高并发调度" },
		],
	},
	{
		key: "机器学习",
		title: "机器学习",
		children: [
			{ key: "推理优化", title: "推理优化" },
			{ key: "推荐系统", title: "推荐系统" },
		],
	},
	{ key: "产品设计", title: "产品设计" },
];

function Playground() {
	const [showLine, setShowLine] = useState(true);
	const [checkable, setCheckable] = useState(false);
	const [selected, setSelected] = useState<string[]>(["分布式存储"]);
	const [checked, setChecked] = useState<string[]>(["推理优化"]);
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={showLine} onChange={setShowLine}>
						参考线
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={checkable} onChange={setCheckable}>
						可勾选
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				footer={
					<span>
						{checkable
							? `勾了 ${checked.join("、") || "无"}`
							: `选中 ${selected[0] ?? "无"}`}
					</span>
				}
			>
				<div className="w-full max-w-sm">
					<Tree
						aria-label="技能"
						checkable={checkable}
						checkedKeys={checked}
						defaultExpandedKeys={["系统架构", "分布式存储"]}
						onCheck={setChecked}
						onSelect={setSelected}
						selectedKeys={selected}
						showLine={showLine}
						treeData={SKILLS}
					/>
				</div>
			</Stage>
		</div>
	);
}

/** 标签页的一个词：名字和人数，人数靠右。 */
const term = (
	key: string,
	people: number,
	children?: TreeDataNode[],
): TreeDataNode => ({
	children,
	key,
	title: (
		<>
			<span className="truncate">{key}</span>
			<span className="ms-auto shrink-0 text-fg-tertiary text-xs tabular-nums">
				{people} 人
			</span>
		</>
	),
});

const TERMS = [
	term("推荐系统", 412, [term("召回", 128), term("精排", 96)]),
	term("大模型", 268, [term("推理优化", 74)]),
];

function Usage() {
	const [selected, setSelected] = useState<string[]>([]);
	const [orgs, setOrgs] = useState<string[]>(["技术中心"]);
	return (
		<ExampleGrid>
			<Example
				description="标签页的层级：带参考线，人数放进标题里靠右。"
				title="技能层级"
			>
				<div className="w-full">
					<Tree
						aria-label="技能层级"
						defaultExpandedKeys={["推荐系统"]}
						onSelect={setSelected}
						selectedKeys={selected}
						showLine
						treeData={TERMS}
					/>
				</div>
			</Example>
			<Example
				description="勾一个组织不牵连上下级；组织选择器自己把被上级盖住的各级画成勾上、不能取消。"
				title="勾选组织"
			>
				<div className="w-full">
					<Tree
						aria-label="组织"
						checkable
						checkedKeys={orgs}
						defaultExpandedKeys={["技术中心"]}
						onCheck={setOrgs}
						treeData={[
							{
								key: "技术中心",
								title: "技术中心",
								children: [
									{ key: "平台技术部", title: "平台技术部" },
									{ key: "推荐算法部", title: "推荐算法部" },
								],
							},
							{ key: "增长中心", title: "增长中心" },
						]}
					/>
				</div>
			</Example>
		</ExampleGrid>
	);
}

export function TreePage() {
	return (
		<DocPage
			facts={["一行 32 高、每级缩进 20", "整行响应", "键盘走行与展开"]}
			rules={{
				notes: [
					"有清晰上下级的数据用树：技能的宽细、组织的上下级。",
					"标题里可以放几样东西，靠右的写 ms-auto；树只管行的高度、缩进和状态。",
					"展开交给调用处时给 expandedKeys 和 onExpand，只要初值时给 defaultExpandedKeys。",
					"点一行就是选中它；checkable 时点一行是勾选，勾一个不牵连上下级。",
					"上下键走行，右键展开、左键收起，Enter 和空格同点这一行，* 展开同级的全部。",
				],
				usage: `<Tree\n  onSelect={(keys) => setSelected(keys)}\n  selectedKeys={selected}\n  treeData={nodes}\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用树" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
