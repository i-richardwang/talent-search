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
		title: "人才池",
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
			facts={["640px 宽、距顶 15vh", "一项 36px 高、14px 字", "图标 18px"]}
			rules={{
				notes: [
					"照 lobehub 的 CommandMenu：输入框在上、分组列表在中间、底栏写回车打开和方向键选择。",
					"一项 36px 高，左右 16px，图标 18px、和文字隔 10px；有说明时在标题下面一行 12px 小字。",
					"分组之间不画线，组名 12px；打开时从上方落下，关上时原路收回，系统设了减少动效时直接出现和消失。",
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
