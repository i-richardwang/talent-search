import { Download, List } from "lucide-react";
import { useState } from "react";
import { ActionIcon } from "#/components/ui/action-icon";
import { Block } from "#/components/ui/block";
import { Checkbox } from "#/components/ui/checkbox";
import { Toolbar, ToolbarButton } from "#/components/ui/toolbar";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

/** 合成的候选人，勾选示例用。 */
const CANDIDATES = [
	{ id: "Talent 0101", summary: "推荐系统 · 累计 6 年" },
	{ id: "Talent 0214", summary: "搜索排序 · 累计 4 年" },
	{ id: "Talent 0357", summary: "特征工程 · 累计 8 年" },
	{ id: "Talent 0480", summary: "实时计算 · 累计 3 年" },
];

function Appearance() {
	return (
		<Stage footer={<span>左右方向键在按钮间移动</span>}>
			<Bar count={3} onClear={() => {}} />
		</Stage>
	);
}

function Bar({ count, onClear }: { count: number; onClear: () => void }) {
	return (
		<Toolbar aria-label="已选择的人" count={count} onClear={onClear}>
			<ToolbarButton
				render={<ActionIcon icon={List} size="small" title="已选的人" />}
			/>
			<ToolbarButton
				render={
					<ActionIcon icon={Download} size="small" title={`导出 ${count} 人`} />
				}
			/>
		</Toolbar>
	);
}

function PickDockExample() {
	const [picked, setPicked] = useState<string[]>(["Talent 0101"]);
	const toggle = (id: string, checked: boolean) =>
		setPicked((current) =>
			checked ? [...current, id] : current.filter((one) => one !== id),
		);
	return (
		<div className="flex w-full flex-col gap-3">
			<Block gap={0} variant="outlined">
				{CANDIDATES.map((candidate) => (
					<div className="flex items-center gap-3 px-3 py-2" key={candidate.id}>
						<Checkbox
							checked={picked.includes(candidate.id)}
							onChange={(checked) => toggle(candidate.id, checked)}
						>
							<span className="text-sm">{candidate.id}</span>
						</Checkbox>
						<span className="ml-auto text-fg-tertiary text-xs">
							{candidate.summary}
						</span>
					</div>
				))}
			</Block>
			<div className="h-16">
				{picked.length > 0 && (
					<Bar count={picked.length} onClear={() => setPicked([])} />
				)}
			</div>
		</div>
	);
}

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="批量操作只在选择非空时出现：先勾候选人，工具条带着人数、清空和导出浮上来；清空后收起。"
				title="勾选后批量操作"
			>
				<PickDockExample />
			</Example>
		</ExampleGrid>
	);
}

export function ToolbarPage() {
	return (
		<DocPage
			facts={["吸在名单底边、居中", "已选 N 人与清空自带", "出现时淡入"]}
			rules={{
				notes: [
					"批量操作用选择非空时出现的 Toolbar，选择清空时整栏收起，不留一栏禁用的按钮。",
					"按钮经 ToolbarButton 的 render 交进来，左右方向键在它们之间移动焦点。",
					"整栏写 aria-label 说明它操作的是什么。",
					"「已选 N 人」、清空和它前面的竖线是工具条自带的，调用处只交批量动作。",
					"工具条自己吸在所在滚动区的底边、居中，放在名单后面即可，不另包定位。",
					"出现时只淡入；系统设了减少动效时直接出现。",
				],
				usage: `<Toolbar aria-label="已选择的人" count={picked.length} onClear={clear}>\n  <ToolbarButton render={<ActionIcon icon={Download} size="small" title="导出" />} />\n</Toolbar>`,
			}}
			sections={[
				{ children: <Appearance />, id: "appearance", title: "外观" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
