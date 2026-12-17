import { useEffect, useState } from "react";
import type { SearchOutcome } from "#/capabilities/search/result";
import { Checkbox } from "#/components/ui/checkbox";
import { PickDock } from "#/routes/s/$turnId/-components/pick-dock";
import { ResultList } from "#/routes/s/$turnId/-components/result-list";
import { usePicks } from "#/routes/s/$turnId/-lib/picks";
import { Control, Controls } from "../../kit/controls";
import { type FlowStep, FlowTable } from "../../kit/flow";
import { DocPage } from "../../kit/page";
import { Example, ExampleGrid, Stage } from "../../kit/stage";
import { Routed } from "../../routed";
import { SPEC } from "../../samples/conditions";
import { firstOf, OUTCOME, OVER_LIMIT } from "../../samples/people";
import { LATEST_TURN_ID } from "../../samples/thread";

function Playground() {
	const [narrowed, setNarrowed] = useState(false);
	const [over, setOver] = useState(false);
	const outcome = firstOf(
		OUTCOME,
		narrowed ? 3 : OUTCOME.results.length,
		over ? OVER_LIMIT : OUTCOME.total,
	);
	const picks = usePicks(LATEST_TURN_ID, outcome);
	const noop = () => {};
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control>
					<Checkbox checked={narrowed} onChange={setNarrowed}>
						改了筛选，只剩前三人
					</Checkbox>
				</Control>
				<Control>
					<Checkbox checked={over} onChange={setOver}>
						符合条件的人超过显示上限
					</Checkbox>
				</Control>
			</Controls>
			<Stage
				className="items-stretch p-4"
				footer={
					<span>
						{picks.picked.size > 0
							? `已选 ${picks.picked.size} 人，名单上勾着 ${picks.shownPicked.length} 人`
							: "勾名单左边的框开始挑人"}
					</span>
				}
			>
				<div className="mx-auto w-full max-w-(--container-page)">
					<Routed url={`/s/${LATEST_TURN_ID}`}>
						<ResultList
							canMore={false}
							personId={undefined}
							failure={null}
							growing={false}
							wait={null}
							mode="conversation"
							onChange={noop}
							onEditQuery={noop}
							onMore={noop}
							onReviseQuery={noop}
							outcome={outcome}
							picks={picks}
							spec={SPEC}
							turnId={LATEST_TURN_ID}
						/>
					</Routed>
				</div>
			</Stage>
		</div>
	);
}

const STEPS: FlowStep[] = [
	[
		"勾人",
		"点名单左边的选择框，表头那一个全选；或者 ↑↓ 移到一个人，按空格",
		"选了第一个人，名单下沿浮出操作栏；一个都没选时它不出现",
	],
	[
		"连选",
		"按住 Shift 点另一个人的选择框",
		"上次点过的人到这个人之间的所有人都选上，已经选上的不取消",
	],
	[
		"看已选的人",
		"点操作栏上的「已选 N 人」",
		"弹层按名次列出已选的人，每行可以移除；改过筛选后不在名单上的人标出来",
	],
	[
		"加入清单",
		"点操作栏上的「加入清单」",
		"弹层里选一份能加人的寻访清单或新建一份，已选的人一起加进去",
	],
	[
		"清空",
		"点「清空」，或没打开详情时按 Esc",
		"已选的人全部清掉；换一次搜索时也清空，不带到别的名单上",
	],
];

// 先以完整名单初始化并选中前 count 人，再切换为传入的 outcome，以模拟筛选后部分已选人员不在当前列表的场景
function Dock({
	count,
	outcome = OUTCOME,
}: {
	count: number;
	outcome?: SearchOutcome;
}) {
	const [shown, setShown] = useState(OUTCOME);
	const picks = usePicks(LATEST_TURN_ID, shown);
	const { setShown: pick } = picks;
	useEffect(() => {
		pick(OUTCOME.results.slice(0, count).map((r) => r.person.personId));
		setShown(outcome);
	}, [count, outcome, pick]);
	return (
		<div className="flex w-full justify-center">
			<PickDock collect picks={picks} />
		</div>
	);
}

// 提升到模块级保持引用稳定，避免触发 Dock 的 useEffect 重复重置选中状态
const NARROWED = firstOf(OUTCOME, 3);

function Usage() {
	return (
		<ExampleGrid>
			<Example
				description="选了几个人时的操作栏：数字是入口，点开能看是谁、逐个移除；「加入清单」把这些人一起放进一份寻访清单。"
				title="选了两个人"
			>
				<Dock count={2} />
			</Example>
			<Example
				description="改筛选后，先前选的人不会从已选里消失。点开「已选」能看到哪几位不在当前名单上，也只能在这里移除他们。"
				title="有人不在名单上"
			>
				<Dock count={5} outcome={NARROWED} />
			</Example>
		</ExampleGrid>
	);
}

export function PickingPage() {
	return (
		<DocPage
			facts={[`${STEPS.length} 个步骤`, "选择非空才出现", "加入清单"]}
			rules={{
				notes: [
					"批量操作用选择非空时才出现的 Toolbar；一个都没选时不渲染。",
					"已选的人是选中那一刻的快照：改筛选不会让人从已选里消失，换一次搜索或点「清空」才清空。",
					"已选的人按名次排，名单上不另画分数。",
					"选择状态只在内存里，不写进地址。",
				],
				usage: `const picks = usePicks(turnId, outcome);\n\n<PickDock picks={picks} root={rootTurnId} />`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用挑选" },
				{ children: <FlowTable steps={STEPS} />, id: "flow", title: "流程" },
				{ children: <Usage />, id: "usage", title: "操作栏的几种情形" },
			]}
		/>
	);
}
