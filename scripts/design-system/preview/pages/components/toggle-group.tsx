import { GitBranchIcon, KanbanIcon, TableIcon } from "lucide-react";
import { useState } from "react";
import { ToggleGroup } from "#/components/ui/toggle-group";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

function Playground() {
	const [view, setView] = useState<"table" | "board">("table");
	return (
		<Stage
			footer={
				<>
					<span>描边的一组，项与项之间一道竖线</span>
					<span>Tab 进入后用方向键换项</span>
				</>
			}
		>
			<ToggleGroup
				aria-label="展示视图"
				onChange={setView}
				options={[
					{ value: "table", label: "表格", icon: TableIcon },
					{ value: "board", label: "看板视图", icon: KanbanIcon },
				]}
				value={view}
			/>
		</Stage>
	);
}

/** 名单页的页头只放得下图标：每项给 title，读屏和气泡都读它。 */
function IconOnly() {
	const [view, setView] = useState<"table" | "board">("table");
	return (
		<Stage>
			<ToggleGroup
				aria-label="展示视图"
				onChange={setView}
				options={[
					{ value: "table", icon: TableIcon, title: "表格视图" },
					{ value: "board", icon: KanbanIcon, title: "看板视图" },
				]}
				value={view}
			/>
		</Stage>
	);
}

/** 标签页的列表与层级树。 */
function TermsView() {
	const [view, setView] = useState<"table" | "tree">("table");
	return (
		<Stage>
			<ToggleGroup
				aria-label="技能词典视图"
				onChange={setView}
				options={[
					{ value: "table", label: "列表", icon: TableIcon },
					{ value: "tree", label: "层级树", icon: GitBranchIcon },
				]}
				value={view}
			/>
		</Stage>
	);
}

export function ToggleGroupPage() {
	return (
		<DocPage
			facts={["一种外观", "图标、文字或两者都有"]}
			rules={{
				notes: [
					"用于切换同一份数据的不同展示视图（如表格与看板、列表与层级树）。",
					"同一工具栏里与 SearchBar、FilterSelect 并排。",
					"只有图标时每项给 title；高度 28，和页头的图标按钮对齐。",
				],
				usage: `<ToggleGroup
  aria-label="展示视图"
  value={view}
  onChange={setView}
  options={[
    { value: "table", label: "表格", icon: TableIcon },
    { value: "board", label: "看板", icon: KanbanIcon },
  ]}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
				{ children: <IconOnly />, id: "icon-only", title: "只有图标" },
				{ children: <TermsView />, id: "usage", title: "标签页的两种看法" },
			]}
		/>
	);
}
