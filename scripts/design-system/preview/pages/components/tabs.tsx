import { useState } from "react";
import { Tabs, type TabsProps } from "#/components/ui/tabs";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Segmented } from "../../kit/segmented";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

type TabsVariant = NonNullable<TabsProps["variant"]>;

const ITEMS = [
	{ key: "experience", label: "经历" },
	{ key: "evidence", label: "证据" },
	{ key: "raw", label: "简历原文" },
];

const PANEL_TEXT: Record<string, string> = {
	evidence: "任职记录 2 条，简历 3 条，命中「数据平台」「团队管理」。",
	experience: "2019 – 至今 · 数据平台研发，负责离线计算与调度。",
	raw: "这一段还没读过，显示简历里的整段原文。",
};

function Playground() {
	const [active, setActive] = useState("experience");
	const [variant, setVariant] = useState<TabsVariant>("rounded");
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="外观">
					<Segmented<TabsVariant>
						onChange={setVariant}
						options={[
							{ label: "胶囊（rounded）", value: "rounded" },
							{ label: "底线（square）", value: "square" },
						]}
						value={variant}
					/>
				</Control>
			</Controls>
			<Stage
				className="items-stretch justify-start"
				footer={
					<span>
						{variant} · 选中 {active}
					</span>
				}
			>
				<div className="flex flex-col gap-3">
					<Tabs
						activeKey={active}
						items={ITEMS}
						onChange={setActive}
						variant={variant}
					/>
					<p className="text-fg-secondary text-sm leading-6">
						{PANEL_TEXT[active]}
					</p>
				</div>
			</Stage>
		</div>
	);
}

function Usage() {
	const [tab, setTab] = useState("design");
	const [version, setVersion] = useState("v2");
	return (
		<ExampleGrid>
			<Example
				description="栏头上切换同一栏的几块内容，内容由栏自己按 activeKey 画；square 外观沿底线显示 2px 滑块。"
				title="栏头上的分区（square）"
			>
				<Tabs
					activeKey={tab}
					items={[
						{ key: "design", label: "设计" },
						{ key: "changes", label: "修改" },
					]}
					onChange={setTab}
					variant="square"
				/>
			</Example>
			<Example
				description="切换同一处内容的几个版本或几个视图用缺省的 rounded 胶囊滑块，浅底槽配浮起滑块。"
				title="版本切换（rounded）"
			>
				<Tabs
					activeKey={version}
					items={[
						{ key: "v2", label: "新版简历" },
						{ key: "v1", label: "历史版本" },
					]}
					onChange={setVersion}
				/>
			</Example>
		</ExampleGrid>
	);
}

export function TabsPage() {
	return (
		<DocPage
			facts={[
				"rounded 胶囊（缺省）与 square 底线两种外观",
				"标签高 32、左右内边距 12、字号 13",
				"只切换，不带面板",
			]}
			rules={{
				notes: [
					"一排页签用 Tabs；名单筛选一维一个 FilterButton，视图切换用 ToggleGroup，表单里的单选用 Radio。",
					"Tabs 只画一排标签，内容由调用处按 activeKey 渲染。",
					"选中态只切换主色与滑块位置，不加粗字重，避免中文宽度抖动。",
					"不覆盖高度、圆角和内边距；宽度属于外层布局。",
				],
				usage: `<Tabs\n  activeKey={tab}\n  items={[\n    { key: "design", label: "设计" },\n    { key: "changes", label: "修改" },\n  ]}\n  onChange={setTab}\n  variant="square"\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用选项卡" },
				{ children: <Usage />, id: "usage", title: "使用场景" },
			]}
		/>
	);
}
