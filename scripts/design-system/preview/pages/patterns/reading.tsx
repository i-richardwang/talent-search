import { type ReactNode, useState } from "react";
import { PersonRecord } from "#/components/person-drawer";
import {
	AppContent,
	useWorkspaceSplit,
	WorkspaceSplit,
} from "#/components/ui/app-layout";
import { Button } from "#/components/ui/button";
import { cn } from "#/kernel/utils";
import { ResultList } from "#/routes/s/$turnId/-components/result-list";
import { Thread } from "#/routes/s/$turnId/-components/thread";
import { usePicks } from "#/routes/s/$turnId/-lib/picks";
import { TaskCard } from "#/routes/tasks/-components/task-card";
import { TermRecord } from "#/routes/terms/-components/term-drawer";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Segmented } from "../../kit/segmented";
import { Stage } from "../../kit/stage";
import { Routed, useOpenPersonId } from "../../routed";
import { SKILL_DETAIL, TASK_LANES } from "../../samples/admin";
import { SPEC } from "../../samples/conditions";
import { OUTCOME } from "../../samples/people";
import { SAMPLE_TODAY, samplePerson } from "../../samples/person";
import { LATEST_TURN, LATEST_TURN_ID, THREAD } from "../../samples/thread";
import { PersonPane } from "../layouts/detail";

function PersonDetailPane({ close }: { close: () => void }) {
	const data = samplePerson("T0101");
	if (!data) return null;
	return <PersonRecord close={close} data={data} today={SAMPLE_TODAY} />;
}

function Records({ narrow }: { narrow: boolean }) {
	const [open, setOpen] = useState<"person" | "term" | null>(null);
	const close = () => setOpen(null);
	return (
		<Routed url="/terms">
			<Workspace narrow={narrow}>
				<WorkspaceSplit
					detail={
						open === "person" ? (
							<PersonDetailPane close={close} />
						) : open === "term" ? (
							<TermRecord
								close={close}
								rejudge={() => {}}
								term={SKILL_DETAIL}
							/>
						) : null
					}
				>
					<div className="flex flex-wrap gap-3 p-6">
						<Button onClick={() => setOpen("person")}>
							数据页：打开 Talent 0101
						</Button>
						<Button onClick={() => setOpen("term")}>
							「标签」页：打开「推荐系统」
						</Button>
					</div>
				</WorkspaceSplit>
			</Workspace>
		</Routed>
	);
}

/** 工作区多宽由外面这层决定，并排还是占满由分栏自己判断。 */
function Workspace({
	narrow,
	children,
}: {
	narrow: boolean;
	children: ReactNode;
}) {
	return (
		<div className={cn("flex h-160 w-full", narrow && "mx-auto max-w-lg")}>
			<AppContent>{children}</AppContent>
		</div>
	);
}

const SYNC_LANE = TASK_LANES.find((lane) => lane.kind === "sync");

function Logs() {
	return (
		<div className="flex flex-col gap-3">
			<Routed url="/tasks">
				<ul>
					{SYNC_LANE && (
						<TaskCard
							busy={false}
							judge="model"
							lane={SYNC_LANE}
							onDone={() => {}}
						/>
					)}
				</ul>
			</Routed>
			<p className="text-fg-secondary text-xs">
				设计系统不连服务端：打开「日志」时取日志失败，详情里说取不到。
			</p>
		</div>
	);
}

function Names({ selected }: { selected: string | undefined }) {
	const picks = usePicks(LATEST_TURN_ID, OUTCOME);
	const noop = () => {};
	return (
		<ResultList
			canMore={false}
			personId={selected}
			failure={null}
			growing={false}
			wait={null}
			mode="conversation"
			onChange={noop}
			onEditQuery={noop}
			onMore={noop}
			onReviseQuery={noop}
			outcome={OUTCOME}
			picks={picks}
			spec={SPEC}
			turnId={LATEST_TURN_ID}
		/>
	);
}

function SearchPeople() {
	const personId = useOpenPersonId();
	const wide = useWorkspaceSplit();
	return (
		<WorkspaceSplit
			aside={
				wide && (
					<Thread
						earlier={THREAD.slice(0, -1)}
						fault={null}
						latest={LATEST_TURN}
						onAnswer={() => true}
						onQuery={() => true}
						onRetry={() => {}}
						progress={null}
						understanding
						viewing={LATEST_TURN_ID}
						waiting={false}
					/>
				)
			}
			detail={personId && <PersonPane personId={personId} />}
			label={personId ? "人员详情" : "对话"}
		>
			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				<Names selected={personId} />
			</div>
		</WorkspaceSplit>
	);
}

function Split({
	footer,
	children,
}: {
	footer: string;
	children: (narrow: boolean) => ReactNode;
}) {
	const [layout, setLayout] = useState<"wide" | "narrow">("wide");
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="工作区宽度">
					<Segmented<"wide" | "narrow">
						onChange={setLayout}
						options={[
							{ label: "宽：并排", value: "wide" },
							{ label: "窄：占满", value: "narrow" },
						]}
						value={layout}
					/>
				</Control>
			</Controls>
			<Stage className="items-stretch p-0" footer={<span>{footer}</span>}>
				{children(layout === "narrow")}
			</Stage>
		</div>
	);
}

export function ReadingPage() {
	return (
		<DocPage
			facts={["列表旁的详情", "任务日志", "对话与人的详情"]}
			rules={{
				notes: [
					"列表加详情只用 WorkspaceSplit：工作区够宽时并排，不够时详情占满、页头左边是返回，列表保持挂载。",
					"详情由地址决定开合，关掉回到列表地址，搜索词和页码原样保留。",
					"任务的原始输出不做页面内容，按次收在「日志」详情里，打开才取。",
					"名单页的右栏由对话线程和人的详情共用：点开人时换成详情，关掉回到线程。两样顶上都是一条页头，详情的页头写着姓名和工号，滚到哪都在。",
					"一个对象的几条属性用 Descriptions：详情里的词、人的概要、右栏的人，写法同一种。",
					"整块可点的名单行是真链接，支持中键、右键和键盘；详情里不画名单上已有的分数和名次。",
				],
				usage: `<WorkspaceSplit\n  detail={\n    open && (\n      <DetailDrawer close={close} title={term.canonical}>\n        …\n      </DetailDrawer>\n    )\n  }\n>\n  <AdminPage title="技能词典">…</AdminPage>\n</WorkspaceSplit>`,
			}}
			sections={[
				{
					children: (
						<Split footer="列表保持原样，关掉详情接着看下一行">
							{(narrow) => <Records narrow={narrow} />}
						</Split>
					),
					id: "record",
					title: "详情：数据页与「标签」页",
				},
				{ children: <Logs />, id: "logs", title: "任务日志" },
				{
					children: (
						<Split footer="点名单上的名字打开详情；关闭回到名单，名单不动">
							{(narrow) => (
								<Routed url={`/s/${LATEST_TURN_ID}`}>
									<Workspace narrow={narrow}>
										<SearchPeople />
									</Workspace>
								</Routed>
							)}
						</Split>
					),
					id: "detail",
					title: "人的详情",
				},
			]}
		/>
	);
}
