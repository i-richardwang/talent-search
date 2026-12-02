import { useState } from "react";
import { FilterPills } from "#/components/ui/filter-pills";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

const OPTIONS = [
	{ value: "all", label: "全部" },
	{ value: "internal", label: "在职员工" },
	{ value: "external", label: "外部候选人" },
] as const;

function Playground() {
	const [value, setValue] = useState<"all" | "internal" | "external">("all");
	return (
		<Stage
			footer={
				<>
					<span>24px 高度、全圆角、无外槽</span>
					<span>与 FilterButton 对齐，适合工具栏单行排布</span>
				</>
			}
		>
			<FilterPills
				aria-label="成员类型"
				onChange={setValue}
				options={OPTIONS}
				value={value}
			/>
		</Stage>
	);
}

export function FilterPillsPage() {
	return (
		<DocPage
			facts={["24px 紧凑行高", "无外层灰槽", "选中二级填充"]}
			rules={{
				notes: [
					"工具栏内的轻量分类切换使用 FilterPills，与同行的 FilterButton 和紧凑 SearchBar 保持同一行高。",
					"未选中项保持透明无框，选中项切为二级填充与正文色，避免笨重的胶囊套娃。",
				],
				usage: `<FilterPills
  aria-label="成员类型"
  options={[
    { value: "all", label: "全部" },
    { value: "internal", label: "在职员工" },
    { value: "external", label: "外部候选人" },
  ]}
  value={type}
  onChange={setType}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
			]}
		/>
	);
}
