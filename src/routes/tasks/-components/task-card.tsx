import { Link } from "@tanstack/react-router";
import {
	CalendarClockIcon,
	ChevronDownIcon,
	PlayIcon,
	ScrollTextIcon,
} from "lucide-react";
import { useId, useState } from "react";
import type { DeriveProgress } from "#/capabilities/corpus/derive";
import type { Judge } from "#/capabilities/corpus/judgment";
import type {
	TaskLane,
	TaskPages,
	TaskRunView,
} from "#/capabilities/corpus/tasks";
import { StatusIcon } from "#/components/status-badge";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Block, BlockLink } from "#/components/ui/block";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Collapsible, CollapsibleTrigger } from "#/components/ui/collapsible";
import { GroupCard } from "#/components/ui/group-card";
import { Icon } from "#/components/ui/icon";
import { Progress } from "#/components/ui/progress";
import { Text } from "#/components/ui/text";
import { toast } from "#/components/ui/toast";
import { dots, integer } from "#/kernel/format";
import type { TaskKind } from "#/kernel/task";
import { cn } from "#/kernel/utils";
import {
	requestTask,
	setAutomaticDeriveEnabled,
} from "#/surfaces/rpc/admin-functions";
import { TablePageLink, TablePager } from "../../-components/table-pager";
import { ago } from "../../-lib/recent";
import { RUN_STATUS, runSummary, runTook, TASK_NAME } from "../-lib/labels";

const agoOf = (run: TaskRunView) =>
	ago({ ageSeconds: run.ageSeconds, at: run.startedAt });

function at(kind: TaskKind, page: number) {
	return (previous: TaskPages): TaskPages => ({
		...previous,
		[kind]: page > 1 ? page : undefined,
	});
}

function Latest({ latest }: { latest: TaskRunView }) {
	const status = RUN_STATUS[latest.outcome];
	return (
		<span className="inline-flex items-center gap-1.5 tabular-nums">
			<StatusIcon tone={status.tone} />
			<span>{dots(status.label, `${agoOf(latest)}开始`, runTook(latest))}</span>
		</span>
	);
}

export function TaskCard({
	lane,
	busy,
	judge,
	onDone,
}: {
	lane: TaskLane;
	busy: boolean;
	judge: Judge;
	onDone: () => void | Promise<void>;
}) {
	const { kind, latest, derivation } = lane;
	const progress = derivation?.progress;
	const [saving, setSaving] = useState(false);
	async function setSchedule(enabled: boolean) {
		setSaving(true);
		try {
			await setAutomaticDeriveEnabled({ data: enabled });
			await onDone();
		} catch {
			toast.error({ title: "未能确认自动解析设置，请刷新后查看" });
		} finally {
			setSaving(false);
		}
	}
	const off = kind === "review" && judge === "off";
	const job = kind === "sync" || off ? null : kind;
	const unfinished =
		progress && progress.done < progress.total ? progress : null;
	const pending = unfinished?.externalPending ?? 0;
	const history = lane.runs.total > 0;

	async function request() {
		if (!job) return;
		try {
			const { queued } = await requestTask({ data: job });
			if (!queued)
				toast.warning({
					description: "等排在前面的任务跑完再试。",
					id: "task-queued",
					title: `已有任务在排队，这次${TASK_NAME[kind]}没有加入`,
				});
			await onDone();
		} catch {
			toast.error({
				title: "没能确认任务是否加入队列",
				description: "请刷新任务状态后再试。",
			});
		}
	}

	return (
		<li>
			<GroupCard
				desc={
					!latest ? (
						"还没有运行过"
					) : lane.runs.page > 1 ? (
						<Latest latest={latest} />
					) : undefined
				}
				extra={
					job && (
						<Button disabled={busy} icon={PlayIcon} onClick={request}>
							立即运行
						</Button>
					)
				}
				title={TASK_NAME[kind]}
			>
				{(derivation || off || history) && (
					<div className="flex flex-col gap-4">
						{derivation && (
							<Checkbox
								checked={derivation.automatic}
								disabled={saving}
								onChange={setSchedule}
							>
								自动解析经历
							</Checkbox>
						)}
						{off && (
							<Alert title="自动整理已关闭，标签不再更新" type="secondary" />
						)}
						{unfinished && <DeriveBar progress={unfinished} />}
						{pending > 0 && (
							<Text size="sm" type="secondary">
								还有 {integer(pending)}{" "}
								份能力抽取或序列对齐结果等待外部服务提交。
							</Text>
						)}
						{history && <RunHistory lane={lane} />}
					</div>
				)}
			</GroupCard>
		</li>
	);
}

// 向下取整，避免未全部完成时提前显示 100%。
const percentOf = (done: number, total: number) =>
	Math.floor((done / total) * 100);

function DeriveBar({ progress }: { progress: DeriveProgress }) {
	const { total, extractDone, alignDone } = progress;
	const steps =
		alignDone === null
			? [{ label: "经历索引", done: extractDone }]
			: [
					{ label: "能力抽取", done: extractDone },
					{ label: "岗位序列对齐", done: alignDone },
				];
	return (
		<Block gap={10} padding={16}>
			{steps.map(({ label, done }) => (
				<div className="space-y-2" key={label}>
					<div className="flex items-baseline justify-between gap-2 text-fg-tertiary text-xs tabular-nums">
						<span>
							{label} {integer(done)} / {integer(total)}
						</span>
						<span className="text-fg-secondary">{percentOf(done, total)}%</span>
					</div>
					<Progress aria-label={label} max={total} value={done} />
				</div>
			))}
		</Block>
	);
}

function RunHistory({ lane }: { lane: TaskLane }) {
	const { kind, runs } = lane;
	const panelId = useId();
	const [expanded, setExpanded] = useState(true);
	return (
		<section className="flex flex-col">
			<CollapsibleTrigger
				onOpenChange={setExpanded}
				open={expanded}
				panelId={panelId}
			>
				<Icon
					className="text-fg-tertiary"
					icon={CalendarClockIcon}
					size="small"
				/>
				<Text size="sm" type="secondary" weight="medium">
					运行记录
				</Text>
			</CollapsibleTrigger>
			<Collapsible id={panelId} open={expanded}>
				<div className="flex flex-col gap-2 pt-2">
					<ol className="flex flex-col gap-0.5">
						{runs.rows.map((run, index) => (
							<RunRow
								defaultExpanded={runs.page === 1 && index === 0}
								key={run.id}
								run={run}
							/>
						))}
					</ol>
					{runs.pages > 1 && (
						<TablePager
							linkTo={(to, state) => (
								<TablePageLink
									{...state}
									resetScroll={false}
									search={at(kind, to)}
									to="/tasks"
								/>
							)}
							table={runs}
							units={{ row: "次", total: "次运行" }}
						/>
					)}
				</div>
			</Collapsible>
		</section>
	);
}

function RunRow({
	run,
	defaultExpanded,
}: {
	run: TaskRunView;
	defaultExpanded: boolean;
}) {
	const status = RUN_STATUS[run.outcome];
	const summary = runSummary(run);
	const [showError, setShowError] = useState(defaultExpanded);
	const title = `${agoOf(run)}开始的${TASK_NAME[run.kind]}`;
	return (
		<Block
			as="li"
			className="group/reveal"
			clickable
			gap={4}
			paddingBlock={4}
			paddingInline={8}
			variant="borderless"
		>
			<div className="flex min-h-7 items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<StatusIcon tone={status.tone} />
					<Text className="shrink-0" weight="medium">
						<BlockLink
							aria-label={`${title}的运行记录`}
							className="text-fg"
							render={
								<Link
									to="/tasks/$runId"
									params={{ runId: String(run.id) }}
									search={true}
									preload={false}
								/>
							}
						>
							{status.label}
						</BlockLink>
					</Text>
					{summary && (
						<Text className="tabular-nums" size="xs" type="secondary">
							{summary}
						</Text>
					)}
				</div>
				<div className="flex flex-none items-center gap-2">
					<Text
						className="tabular-nums"
						size="xs"
						title={run.startedAt}
						type="secondary"
					>
						{agoOf(run)}
					</Text>
					{run.error && (
						<ActionIcon
							aria-expanded={showError}
							aria-label={`${showError ? "收起" : "展开"}${title}的错误`}
							className={cn(
								"relative transition-transform duration-200",
								!showError && "-rotate-90",
							)}
							icon={ChevronDownIcon}
							onClick={(event) => {
								event.stopPropagation();
								setShowError((now) => !now);
							}}
							size="small"
							title={showError ? "收起错误" : "展开错误"}
						/>
					)}
					<Icon
						aria-hidden
						className="reveal text-fg-tertiary"
						icon={ScrollTextIcon}
						size="small"
					/>
				</div>
			</div>
			{run.error && showError && (
				<Text
					className="relative cursor-text whitespace-pre-wrap break-words px-1"
					size="sm"
					type="tertiary"
				>
					{run.error}
				</Text>
			)}
		</Block>
	);
}
