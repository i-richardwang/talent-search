import { useState } from "react";
import { Block } from "#/components/ui/block";
import { KanbanBoard, type KanbanColumnSpec } from "#/components/ui/kanban";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

type SampleCard = {
	id: string;
	name: string;
	role: string;
	stage: string;
	note?: string;
};

const INITIAL_CARDS: SampleCard[] = [
	{
		id: "c1",
		name: "周明远",
		role: "星云搜索 · 推荐算法专家",
		stage: "推进中",
		note: "已约技术终面，重点看精排架构经验。",
	},
	{
		id: "c2",
		name: "林初夏",
		role: "云图数据 · 资深算法工程师",
		stage: "积极看机会",
		note: "下月可到岗，已发岗位说明。",
	},
	{
		id: "c3",
		name: "陈致远",
		role: "微光科技 · 大模型工程负责人",
		stage: "开放可聊",
	},
];

function Playground() {
	const [cards, setCards] = useState(INITIAL_CARDS);
	const [hidden, setHidden] = useState<string[]>(["暂不看机会"]);
	const [collapsed, setCollapsed] = useState(true);

	const columns: KanbanColumnSpec<SampleCard>[] = [
		{
			key: "开放可聊",
			label: "开放可聊",
			indicator: (
				<span className="inline-block size-2 rounded-full bg-success" />
			),
			items: cards.filter((c) => c.stage === "开放可聊"),
			droppable: true,
		},
		{
			key: "积极看机会",
			label: "积极看机会",
			indicator: (
				<span className="inline-block size-2 rounded-full bg-success" />
			),
			items: cards.filter((c) => c.stage === "积极看机会"),
			droppable: true,
		},
		{
			key: "推进中",
			label: "推进中",
			indicator: <span className="inline-block size-2 rounded-full bg-info" />,
			items: cards.filter((c) => c.stage === "推进中"),
			droppable: true,
		},
		{
			key: "暂不看机会",
			label: "暂不看机会",
			indicator: (
				<span className="inline-block size-2 rounded-full bg-fg-quaternary" />
			),
			items: cards.filter((c) => c.stage === "暂不看机会"),
			droppable: true,
		},
	];

	return (
		<Stage
			footer={
				<>
					<span>300px 无描边浅底色列 · 轻投影卡片</span>
					<span>拖拽卡片流转阶段，列菜单可隐藏至右侧折叠栏</span>
				</>
			}
		>
			<div className="h-80 w-full">
				<KanbanBoard
					className="h-full px-0 pb-0"
					columns={columns}
					getItemId={(item) => item.id}
					hiddenCollapsed={collapsed}
					hiddenKeys={hidden}
					onHideColumn={(key) =>
						setHidden((prev) => Array.from(new Set([...prev, key])))
					}
					onMoveItem={(item, _from, to) =>
						setCards((prev) =>
							prev.map((c) => (c.id === item.id ? { ...c, stage: to } : c)),
						)
					}
					onRestoreColumn={(key) =>
						setHidden((prev) => prev.filter((k) => k !== key))
					}
					onToggleHiddenCollapsed={setCollapsed}
					renderCard={(item) => (
						<Block clickable gap={6} padding={12} variant="borderless">
							<div className="flex items-center justify-between gap-2">
								<Text size="sm" weight="medium">
									{item.name}
								</Text>
								<Tag size="small">{item.stage}</Tag>
							</div>
							<Text className="truncate" size="xs" type="secondary">
								{item.role}
							</Text>
							{item.note && (
								<Text className="line-clamp-2" size="xs" type="tertiary">
									{item.note}
								</Text>
							)}
						</Block>
					)}
				/>
			</div>
		</Stage>
	);
}

export function KanbanPage() {
	return (
		<DocPage
			facts={[
				"300px 固定列宽横向滚动",
				"无描边浅底色列 + 轻投影卡片",
				"拖拽跨列流转 + 右侧已隐藏列面板",
			]}
			rules={{
				notes: [
					"看板用于承载具有清晰阶段流转的多列工作流，全宽铺满内容区，不套在表格外框里。",
					"不可拖入的列在拖拽开始时自动降不透明度，可拖入列悬停呈现主色内描边。",
				],
				usage: `<KanbanBoard
  columns={columns}
  getItemId={(item) => item.id}
  onMoveItem={handleMove}
  renderCard={(item) => <Card item={item} />}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "阶段泳道与拖拽" },
			]}
		/>
	);
}
