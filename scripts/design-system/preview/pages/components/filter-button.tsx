import { useState } from "react";
import { FilterButton, FilterSelect } from "#/components/ui/filter-button";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";

const LEVELS = [
	{ value: "", label: "不限" },
	{ value: "P6", label: "P6" },
	{ value: "P7", label: "P7" },
	{ value: "P8", label: "P8", disabled: true },
];

const CHANNELS = [
	{ value: "social", label: "社招" },
	{ value: "campus", label: "校招" },
	{ value: "intern", label: "实习转正", disabled: true },
];

const SORTS = [
	{ value: "follow", label: "跟进日从早到晚" },
	{ value: "recent", label: "联系日从新到旧" },
	{ value: "name", label: "姓名" },
];

function Playground() {
	const [level, setLevel] = useState("");
	const [channels, setChannels] = useState<string[]>(["social"]);
	const [sort, setSort] = useState("follow");
	return (
		<Stage
			footer={
				<>
					<span>24px 高，两端全圆，12px 字</span>
					<span>悬停、菜单开着、选了东西时正文色字、二级填充</span>
				</>
			}
		>
			<div className="flex flex-wrap items-center gap-1">
				<FilterSelect
					label="职级"
					onChange={setLevel}
					options={LEVELS}
					value={level}
				/>
				<FilterSelect
					label="招聘渠道"
					multiple
					onChange={setChannels}
					options={CHANNELS}
					value={channels}
				/>
				<FilterSelect
					label="排序"
					onChange={setSort}
					options={SORTS}
					value={sort}
				/>
			</div>
		</Stage>
	);
}

function States() {
	return (
		<ExampleGrid>
			<Example description="没选时钮上只写维名。" title="没选">
				<FilterButton>序列</FilterButton>
			</Example>
			<Example
				description="选了一项写「维名：那一项」，选了几项写几项。"
				title="选了"
			>
				<div className="flex flex-wrap items-center gap-1">
					<FilterButton active>职级：P7</FilterButton>
					<FilterButton active>学历：2 项</FilterButton>
				</div>
			</Example>
		</ExampleGrid>
	);
}

export function FilterButtonPage() {
	return (
		<DocPage
			facts={["一维一个", "全圆", "选了东西铺底"]}
			rules={{
				notes: [
					"名单上方的筛选一维一个 FilterSelect，间隔 4px；它是 FilterButton 加这一维的下拉菜单。",
					"钮上写维度名；选了一项写那一项，选了几项写几项。",
					"单选的第一项是「不限」（排序是缺省的那种排法），选它就是没选；选完菜单收起。",
					"多选是勾选项，可以接着勾，勾了东西时末尾有「清除」。",
					"项后面不写人数，筛完有多少人看名单表头；搜索名单里数到 0 的项给 disabled，已经选中的那一项除外，否则取消不掉。",
				],
				usage: `<FilterSelect
  label="职级"
  onChange={setLevel}
  options={[
    { value: "", label: "不限" },
    { value: "P6", label: "P6" },
  ]}
  value={level}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用" },
				{ children: <States />, id: "states", title: "钮上的字" },
			]}
		/>
	);
}
