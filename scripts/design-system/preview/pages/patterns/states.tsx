import { useEffect, useRef, useState } from "react";
import { Block } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table";
import { toast } from "#/components/ui/toast";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import {
	FAULT_COPY,
	FAULT_EXIT_LABEL,
	faultExits,
} from "#/kernel/search/attempt-fault";
import { KEYWORD_LABEL } from "#/kernel/search/keywords";
import { PageNotFound, TurnNotFound } from "#/routes/-components/dead-end";
import type { Composer } from "#/routes/-components/mode-select";
import { COMMIT_FAILED } from "#/routes/-lib/commit";
import { SKELETON_DELAY } from "#/routes/-lib/delayed";
import { ELAPSED_SHOW_AFTER_MS } from "#/routes/-lib/elapsed";
import { Earlier } from "#/routes/s/$turnId/-components/earlier";
import { ResultList } from "#/routes/s/$turnId/-components/result-list";
import {
	ListFailed,
	NoResults,
} from "#/routes/s/$turnId/-components/result-state";
import { type ListWait, listWait } from "#/routes/s/$turnId/-lib/nav-phase";
import { usePicks } from "#/routes/s/$turnId/-lib/picks";
import { Control, Controls } from "../../kit/controls";
import { DocPage } from "../../kit/page";
import { Segmented } from "../../kit/segmented";
import { Stage } from "../../kit/stage";
import { Routed } from "../../routed";
import { EMPTIES, KEYWORD_SPEC, SPEC } from "../../samples/conditions";
import { EMPTY_OUTCOME, OUTCOME } from "../../samples/people";
import { LATEST_TURN_ID, ROOT_TURN_ID } from "../../samples/thread";

const FAULTS = Object.keys(FAULT_COPY) as AttemptFault[];

type Ending = "results" | "empty" | "failed";

type Step = "understanding" | "searching" | "done";

const OUTCOMES: Record<Ending, typeof OUTCOME> = {
	results: OUTCOME,
	empty: EMPTY_OUTCOME,
	failed: OUTCOME,
};

const STILL = { growing: false, refreshing: false, replacing: false };

function waitOf(step: Step): ListWait | null {
	if (step === "done") return null;
	if (step === "searching")
		return listWait(null, null, { ...STILL, replacing: true });
	return listWait(step, null, STILL);
}

function Run({ ending, step }: { ending: Ending; step: Step }) {
	const outcome = OUTCOMES[ending];
	const picks = usePicks(LATEST_TURN_ID, outcome);
	const failed = ending === "failed" && step === "done";
	const wait = waitOf(step);
	const noop = () => {};
	return (
		<Routed url={`/s/${LATEST_TURN_ID}`}>
			<ResultList
				canMore={false}
				personId={undefined}
				failure={failed ? { fault: "unreachable", onRetry: noop } : null}
				growing={false}
				composer="sentence"
				onChange={noop}
				onEditQuery={noop}
				onMore={noop}
				onReviseQuery={noop}
				outcome={outcome}
				picks={picks}
				spec={SPEC}
				turnId={LATEST_TURN_ID}
				wait={wait}
			/>
		</Routed>
	);
}

function Playground() {
	const [ending, setEnding] = useState<Ending>("results");
	const [step, setStep] = useState<Step>("done");
	const timers = useRef<number[]>([]);
	useEffect(() => () => timers.current.forEach(window.clearTimeout), []);
	const play = () => {
		timers.current.forEach(window.clearTimeout);
		setStep("understanding");
		timers.current =
			ending === "failed"
				? [window.setTimeout(() => setStep("done"), 5000)]
				: [
						window.setTimeout(() => setStep("searching"), 5000),
						window.setTimeout(() => setStep("done"), 6500),
					];
	};
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="这次提交的结局">
					<Segmented<Ending>
						onChange={(next) => {
							setEnding(next);
							setStep("done");
						}}
						options={[
							{ label: "找到人", value: "results" },
							{ label: "没有结果", value: "empty" },
							{ label: "AI 服务不可用", value: "failed" },
						]}
						value={ending}
					/>
				</Control>
				<Control>
					<Button onClick={play}>提交一次</Button>
				</Control>
			</Controls>
			<Stage
				className="items-stretch p-4"
				footer={
					<span>
						{step === "understanding"
							? `正在理解需求，${SKELETON_DELAY / 1000} 秒后换成占位行，表头等过 ${ELAPSED_SHOW_AFTER_MS / 1000} 秒写出已等的秒数`
							: step === "searching"
								? "理解完了，正在搜索"
								: "点「提交一次」查看名单从等待到显示结果的过程。"}
					</span>
				}
			>
				<div className="mx-auto w-full max-w-(--container-page)">
					<Run ending={ending} key={ending} step={step} />
				</div>
			</Stage>
		</div>
	);
}

function Faults() {
	const [last, setLast] = useState<string | null>(null);
	return (
		<div className="flex flex-col gap-3">
			<Block className="overflow-hidden" variant="outlined">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>出错环节</TableHead>
							<TableHead>名单那一列</TableHead>
							<TableHead>下一步</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{FAULTS.map((fault) => (
							<TableRow key={fault}>
								<TableCell className="font-mono text-xs">{fault}</TableCell>
								<TableCell className="w-full">
									<Routed url={`/s/${LATEST_TURN_ID}`}>
										<ListFailed
											fault={fault}
											onRetry={() =>
												setLast(`「${FAULT_COPY[fault].title}」点了重试`)
											}
										/>
									</Routed>
								</TableCell>
								<TableCell className="whitespace-nowrap text-fg-secondary text-xs">
									{faultExits(fault)
										.map((exit) => FAULT_EXIT_LABEL[exit])
										.join("、") || "无"}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Block>
			<p className="text-fg-secondary text-xs">
				{last ??
					"AI 服务连不上或报错时，需求根本没被读过：不说「没读懂」，也不叫人换说法。"}
			</p>
		</div>
	);
}

function Empties() {
	const [composer, setComposer] = useState<Composer>("sentence");
	const [last, setLast] = useState<string | null>(null);
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="搜索方式">
					<Segmented<Composer>
						onChange={setComposer}
						options={[
							{ label: "AI 搜索", value: "sentence" },
							{ label: "关键词搜索", value: "keyword" },
						]}
						value={composer}
					/>
				</Control>
			</Controls>
			<Block className="overflow-hidden" variant="outlined">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>成因</TableHead>
							<TableHead>名单那一列</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{EMPTIES.map(([name, reason, spec]) => (
							<TableRow key={name}>
								<TableCell className="font-mono text-xs">{name}</TableCell>
								<TableCell className="w-full">
									<NoResults
										composer={composer}
										onChange={(next) =>
											setLast(
												next.excluded
													? "换成不符的人那份列表，条件不变"
													: "清除了筛选，同一次搜索换个看法",
											)
										}
										onEditQuery={(example) =>
											setLast(
												composer === "keyword"
													? `光标落进「${KEYWORD_LABEL.what}」框`
													: `光标落进右栏的输入框${example ? `，占位换成「${example}」` : ""}`,
											)
										}
										onReviseQuery={() =>
											setLast("改了搜索条件，记成新的一次搜索")
										}
										onSay={
											composer === "sentence"
												? (text) => setLast(`替 HR 对 AI 说：${text}`)
												: undefined
										}
										onVerifyMore={() => setLast("往后再读一批人的经历")}
										reason={reason}
										spec={composer === "keyword" ? KEYWORD_SPEC : spec}
									/>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			</Block>
			<p className="text-fg-secondary text-xs">
				{last ??
					"成因由检索判定，这里只把它写成结论和一条下一步：按下去名单就变的，或者请 HR 再说一句。"}
			</p>
		</div>
	);
}

const NOT_FOUND = {
	page: PageNotFound,
	turn: TurnNotFound,
} as const;

function NotFound() {
	const [which, setWhich] = useState<keyof typeof NOT_FOUND>("turn");
	const Shown = NOT_FOUND[which];
	return (
		<div className="flex flex-col gap-4">
			<Controls>
				<Control label="地址指向">
					<Segmented<keyof typeof NOT_FOUND>
						onChange={setWhich}
						options={[
							{ label: "不存在的搜索记录", value: "turn" },
							{ label: "不存在的页面", value: "page" },
						]}
						value={which}
					/>
				</Control>
			</Controls>
			<Stage className="min-h-80 items-stretch p-0">
				<Routed url="/s/turn-z9">
					<Shown />
				</Routed>
			</Stage>
		</div>
	);
}

function Events() {
	return (
		<Block className="overflow-hidden" variant="outlined">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>什么时候</TableHead>
						<TableHead>提示</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<TableRow>
						<TableCell className="whitespace-nowrap">提交没成功</TableCell>
						<TableCell className="w-full">
							<Button onClick={() => toast.error(COMMIT_FAILED)} size="small">
								弹出通知
							</Button>
						</TableCell>
					</TableRow>
					<TableRow>
						<TableCell className="whitespace-nowrap">看较早的结果</TableCell>
						<TableCell className="w-full">
							<Routed url={`/s/${ROOT_TURN_ID}`}>
								<Earlier latestId={LATEST_TURN_ID} />
							</Routed>
						</TableCell>
					</TableRow>
				</TableBody>
			</Table>
		</Block>
	);
}

export function StatesPage() {
	return (
		<DocPage
			facts={[
				"先理解再搜索",
				`${FAULTS.length} 种理解失败`,
				`${EMPTIES.length} 种空态`,
				`${Object.keys(NOT_FOUND).length} 种找不到`,
			]}
			rules={{
				notes: [
					"AI 服务没开启或出错时明说，不退回成一份空名单：理解失败不是没有结果。",
					"理解失败时说清是哪个环节出了问题：连不上和报错时需求没被读过，不能说成没读懂，也不叫人换说法。",
					"空态原因由检索层判定，界面为每种原因都给出文案和下一步，不用二手计数重新推断。",
					"空态文案说明当前问题和可执行的下一步，标题已说明的内容不重复。",
					"有要读经历的条件时，名单只列确认留下的人：还没有人确认就写进度，核验中断就给「重试未完成」，读过的人都不符就给「接着看」和「查看 N 人不符」。",
					"一次动作的结果（提交失败、已加入清单）用通知；一直成立的状态（正在看较早的一次）用 Alert；查询条件的注解用行内文字。",
				],
				usage: `<ResultList\n  wait={{ list: "skeleton", phase: "understanding", since: startedAt }}\n  failure={fault ? { fault, onRetry: retry } : null}\n  …\n/>`,
			}}
			sections={[
				{ children: <Playground />, id: "playground", title: "试用：一次提交" },
				{ children: <Faults />, id: "faults", title: "理解失败" },
				{ children: <Empties />, id: "empty", title: "没有结果" },
				{ children: <NotFound />, id: "not-found", title: "找不到" },
				{ children: <Events />, id: "events", title: "页面事件" },
			]}
		/>
	);
}
