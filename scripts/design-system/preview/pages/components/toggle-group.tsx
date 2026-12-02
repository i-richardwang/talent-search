import { KanbanIcon, TableIcon } from "lucide-react";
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
					<span>outlined 描边分隔</span>
					<span>适合列表与看板、表格与树等视图模式切换</span>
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

export function ToggleGroupPage() {
	return (
		<DocPage
			facts={["outlined / borderless 两种外观", "支持图标与文字组合"]}
			rules={{
				notes: [
					"用于切换同一份数据的不同展示视图（如表格与看板、列表与层级树）。",
					"同一工具栏里与 SearchBar、SelectFilter 保持 28px 对齐。",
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
			]}
		/>
	);
}
