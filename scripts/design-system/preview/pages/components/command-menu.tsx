import { FolderOpenIcon, ListIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import { CommandMenu } from "#/components/ui/command-menu";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

const DEMO_ITEMS = [
	{ id: "new", title: "发起新搜索", icon: SquarePenIcon, onSelect: () => {} },
	{ id: "lists", title: "寻访清单", icon: ListIcon, onSelect: () => {} },
	{
		id: "pools",
		title: "外部人才池",
		icon: FolderOpenIcon,
		onSelect: () => {},
	},
];

function Playground() {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const items = needle
		? DEMO_ITEMS.filter((item) => item.title.toLowerCase().includes(needle))
		: DEMO_ITEMS;
	return (
		<Stage
			footer={
				<>
					<span>全局 ⌘K 快速跳转与检索</span>
					<span>支持 ↑/↓ 选择与回车直达</span>
				</>
			}
		>
			<Button onClick={() => setOpen(true)} type="fill">
				打开命令面板
			</Button>
			<CommandMenu
				groups={items.length ? [{ id: "nav", title: "快速导航", items }] : []}
				onOpenChange={setOpen}
				onQueryChange={setQuery}
				open={open}
				query={query}
			/>
		</Stage>
	);
}

export function CommandMenuPage() {
	return (
		<DocPage
			facts={["居中弹层", "分组键盘导航", "跨实体快速检索"]}
			rules={{
				notes: [
					"全站统一占用 ⌘K 快捷键，用于跨页面跳转、直达人员档案、清单、人才池与历史搜索。",
				],
				usage: `<CommandMenu
  open={open}
  onOpenChange={setOpen}
  query={query}
  onQueryChange={setQuery}
  groups={groups}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "交互示例" },
			]}
		/>
	);
}
