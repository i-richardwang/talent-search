import { useState } from "react";
import { choiceItem } from "#/components/person-status";
import { MoreMenu } from "#/components/roster-cells";
import {
	KanbanBoard,
	KanbanCard,
	KanbanCardLink,
	type KanbanColumnSpec,
} from "#/components/ui/kanban";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { STATUS_FIELD } from "#/kernel/person-status";
import { MEMBER_STAGES, type MemberStage } from "#/kernel/sourcing-list";
import { DocPage } from "../../kit/page";
import { Stage } from "../../kit/stage";

type SampleCard = {
	id: string;
	name: string;
	role: string;
	stage: MemberStage;
	follow: string;
};

const INITIAL_CARDS: SampleCard[] = [
	{
		id: "c1",
		name: "周明远",
		role: "星云搜索 · 推荐算法专家",
		stage: "跟进中",
		follow: "12月5日",
	},
	{
		id: "c2",
		name: "林初夏",
		role: "云图数据 · 资深算法工程师",
		stage: "待评估",
		follow: "今天",
	},
	{
		id: "c3",
		name: "陈致远",
		role: "微光科技 · 大模型工程负责人",
		stage: "已推荐",
		follow: " ",
	},
];

function Playground() {
	const [cards, setCards] = useState(INITIAL_CARDS);

	function move(card: SampleCard, stage: MemberStage) {
		setCards((prev) =>
			prev.map((c) => (c.id === card.id ? { ...c, stage } : c)),
		);
		toast.success(`${card.name} 已移到「${stage}」`);
	}

	const columns: KanbanColumnSpec<SampleCard, MemberStage>[] =
		MEMBER_STAGES.map((stage) => ({
			droppable: true,
			emptyText: "把人拖到这里",
			items: cards.filter((c) => c.stage === stage),
			key: stage,
			label: stage,
		}));

	return (
		<Stage
			footer={
				<>
					<span>拖一张卡片换阶段：卡片浮起跟手，原位留空</span>
					<span>键盘和触屏点卡片的「…」选阶段</span>
				</>
			}
		>
			<div className="flex h-80 w-full">
				<KanbanBoard
					columns={columns}
					getItemId={(item) => item.id}
					onMoveItem={(item, _from, to) => move(item, to)}
					renderCard={(item) => (
						<KanbanCard
							extra={
								<MoreMenu
									items={[
										choiceItem({
											label: STATUS_FIELD.stage,
											onChange: (stage) => move(item, stage),
											options: MEMBER_STAGES,
											value: item.stage,
										}),
										{ type: "divider" },
										{ key: "contact", label: "登记联系" },
										{ danger: true, key: "remove", label: "移出清单" },
									]}
									name={item.name}
								/>
							}
						>
							<KanbanCardLink
								draggable={false}
								href={`#${item.id}`}
								onClick={(event) => event.preventDefault()}
							>
								{item.name}
							</KanbanCardLink>
							<Text ellipsis size="xs" type="secondary">
								{item.role}
							</Text>
							<Text ellipsis size="xs" type="secondary">
								{item.follow}
							</Text>
						</KanbanCard>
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
				"列等分铺满，每列不窄于 240px",
				"拖动时卡片浮起，原位留空",
				"「…」里选阶段",
				"列里不写人数",
			]}
			rules={{
				notes: [
					"看板用于承载具有清晰阶段流转的多列工作流，全宽铺满内容区，不套在表格外框里。",
					"每一列都直接画出来，不收起、不隐藏；放不下时看板横向滚动。",
					"不可拖入的列在拖拽开始时自动降不透明度，可拖入列悬停呈现主色内描边。",
					"拖到看板左右边缘时看板跟着滚，Esc 取消；拖动只认鼠标和笔，手指照常滚动。",
					"键盘和触屏换列走卡片的「…」：能改阶段的人打开时顶上是一组阶段单选，和表格里改阶段同一种画法，分隔线下面是别的动作。换列后焦点跟着卡过去，结果用 toast 说一句。",
					"列头不写人数：阶段分布不是要动手的数字。",
				],
				usage: `<KanbanBoard
  columns={columns}
  getItemId={(item) => item.id}
  onMoveItem={handleMove}
  renderCard={(item) => (
    <KanbanCard
      extra={
        <MoreMenu
          items={[
            choiceItem({ label: "阶段", options: STAGES, value: item.stage, onChange }),
            { type: "divider" },
            …其他动作,
          ]}
          name={item.name}
        />
      }
    >
      <KanbanCardLink render={<Link to="…" />}>{item.name}</KanbanCardLink>
      <Text ellipsis size="xs" type="secondary">{item.role}</Text>
    </KanbanCard>
  )}
/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "阶段泳道与换列" },
			]}
		/>
	);
}
