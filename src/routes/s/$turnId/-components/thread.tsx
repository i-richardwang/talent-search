import { Link } from "@tanstack/react-router";
import { EyeIcon, PencilLineIcon, RotateCwIcon } from "lucide-react";
import type { Ref } from "react";
import { QueryBar, type QueryBarHandle } from "#/components/query-bar";
import { Accordion } from "#/components/ui/accordion";
import { ActionIcon } from "#/components/ui/action-icon";
import { Alert } from "#/components/ui/alert";
import { Button } from "#/components/ui/button";
import { Divider } from "#/components/ui/divider";
import { AnsweredQuestion, Question } from "#/components/ui/question";
import { Tag } from "#/components/ui/tag";
import { Text } from "#/components/ui/text";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import { FAULT_COPY, FAULT_EXIT_LABEL } from "#/kernel/search/attempt-fault";
import type { ThreadTurn } from "#/kernel/search/explain";
import type { TurnNotes } from "#/kernel/search/intent";
import { labelsInSentence, type QueryCondition } from "#/kernel/search/query";
import {
	changesOf,
	type QueryInput,
	sameConditions,
} from "#/kernel/search/spec";
import {
	type DiscoveryTrace,
	type FoundTrace,
	type Probe,
	type SubmitIssue,
	stepTitle,
	type TraceStep,
} from "#/kernel/search/trace";
import type { Progress, Turn } from "#/kernel/search/turn";
import {
	Actions,
	AssistantReply,
	ChatProcess,
	Elapsed,
	StatusCell,
	UserBubble,
} from "../../../-components/chat-timeline";
import { ThreadScrollArea } from "../../../-components/thread-scroll-area";
import { ConditionList } from "./condition-detail";

function diff(previous: Turn | null, spec: QueryCondition[]) {
	if (previous === null) return { added: spec, updated: [], removed: [] };
	return changesOf(previous.spec?.conditions ?? [], spec);
}

function Reply({
	previous,
	spec,
	explained,
}: {
	previous: Turn | null;
	spec: QueryCondition[];
	explained: ThreadTurn["explained"];
}) {
	if (previous === null)
		return spec.length > 0 ? (
			<div className="flex flex-col gap-1">
				<p>已按以下条件搜索：</p>
				<ConditionList conditions={spec} explained={explained} />
			</div>
		) : (
			<p>这段需求还搜不了</p>
		);
	const { added, updated, removed } = diff(previous, spec);
	if (added.length === 0 && updated.length === 0 && removed.length === 0)
		return <p>搜索条件未变</p>;
	return (
		<div className="flex flex-col gap-1">
			{added.length > 0 && (
				<>
					<p>已添加：</p>
					<ConditionList conditions={added} explained={explained} />
				</>
			)}
			{updated.length > 0 && (
				<>
					<p>已调整：</p>
					<ConditionList conditions={updated} explained={explained} />
				</>
			)}
			{removed.length > 0 && <p>已移除 {labelsInSentence(removed)}</p>}
		</div>
	);
}

function editText(previous: Turn | null, spec: QueryCondition[]) {
	if (previous === null) return `按条件搜索：${labelsInSentence(spec)}`;
	if (previous.spec && sameConditions(previous.spec.conditions, spec))
		return "搜索条件未变";
	const { added, updated, removed } = diff(previous, spec);
	const parts = [
		added.length > 0 ? `添加 ${labelsInSentence(added)}` : null,
		updated.length > 0 ? `调整 ${labelsInSentence(updated)}` : null,
		removed.length > 0 ? `移除 ${labelsInSentence(removed)}` : null,
	].filter((part) => part !== null);
	return parts.length > 0
		? `你修改了搜索条件：${parts.join("；")}`
		: "你修改了搜索条件";
}

export function Thread({
	earlier,
	latest,
	viewing,
	onQuery,
	onAnswer,
	onRetry,
	waiting,
	understanding,
	composer,
	example,
	progress,
	fault,
	autoFocus = false,
}: {
	earlier: readonly ThreadTurn[];
	latest: ThreadTurn;
	viewing: string;
	progress: Progress | null;
	fault: AttemptFault | null;
	onQuery: (input: QueryInput) => boolean | Promise<boolean>;
	onAnswer: (text: string) => unknown;
	onRetry: () => unknown;
	waiting: boolean;
	understanding: boolean;
	composer?: Ref<QueryBarHandle>;
	example?: string | null;
	autoFocus?: boolean;
}) {
	const rounds = [...earlier, latest];
	const last = earlier.length;
	const latestProgress = progress ?? progressOf(latest);
	const phase = latest.settled ? "settled" : fault ? "failed" : "running";

	return (
		<section aria-label="对话" className="flex h-full flex-col">
			<ThreadScrollArea
				latestId={latest.id}
				phase={phase}
				stepCount={latestProgress.trace.length}
				viewing={viewing}
			>
				<ol className="flex flex-col px-4 pb-6">
					{rounds.map((round, i) => (
						<Round
							current={round.id === viewing}
							failure={i === last ? fault : null}
							key={round.id}
							next={rounds[i + 1] ?? null}
							onRetry={onRetry}
							onAnswer={onAnswer}
							running={i === last && phase === "running"}
							previous={rounds[i - 1] ?? null}
							round={round}
							progress={i === last ? latestProgress : progressOf(round)}
						/>
					))}
				</ol>
			</ThreadScrollArea>
			{understanding && (
				<div className="flex-none px-3 pb-3">
					<QueryBar
						autoFocus={autoFocus}
						focusKey="/"
						onQuery={onQuery}
						placeholder={example ?? "补充或修改需求，例如：最好带过团队"}
						ref={composer}
						waiting={waiting}
					/>
				</div>
			)}
		</section>
	);
}

function ViewResult({ turnId }: { turnId: string }) {
	return (
		<ActionIcon
			icon={EyeIcon}
			render={<Link params={{ turnId }} search={{}} to="/s/$turnId" />}
			size="small"
			title="查看这次的结果"
		/>
	);
}

function Round({
	round,
	previous,
	next,
	current,
	running,
	failure,
	progress: { trace, startedAt },
	onAnswer,
	onRetry,
}: {
	round: ThreadTurn;
	previous: Turn | null;
	next: Turn | null;
	current: boolean;
	running: boolean;
	failure: AttemptFault | null;
	progress: Progress;
	onAnswer: (answer: string) => unknown;
	onRetry: () => unknown;
}) {
	const { said, spec, notes } = round;
	const resultNav = current ? (
		next && <Tag size="small">正在查看</Tag>
	) : (
		<Actions>
			<ViewResult turnId={round.id} />
		</Actions>
	);

	if (said === null)
		return (
			<li aria-current={current ? "page" : undefined} className="group/reveal">
				<Divider className="my-0 py-5">
					<span className="flex min-w-0 items-center gap-1">
						<Tag className="min-w-0 whitespace-normal" icon={PencilLineIcon}>
							{spec && editText(previous, spec.conditions)}
						</Tag>
						{resultNav}
					</span>
				</Divider>
			</li>
		);

	return (
		<li aria-current={current ? "page" : undefined} className="flex flex-col">
			<UserBubble at={round.at} text={said} />
			<AssistantReply at={lastStepAt(round.at, trace)}>
				<div className="flex w-full min-w-0 flex-col gap-2">
					{trace.length > 0 ? (
						<Process live={running} since={startedAt} steps={trace} />
					) : (
						running && (
							<p className="flex items-center gap-1" role="status">
								<Text shiny type="secondary">
									正在理解你的需求…
								</Text>
								<Elapsed since={startedAt} type="tertiary" />
							</p>
						)
					)}
					{spec && (
						<Reply
							explained={round.explained}
							previous={previous}
							spec={spec.conditions}
						/>
					)}
					{spec && notes && (
						<Note next={next} notes={notes} onAnswer={onAnswer} />
					)}
					{failure && <Fault fault={failure} onRetry={onRetry} />}
				</div>
				{resultNav}
			</AssistantReply>
		</li>
	);
}

function progressOf(turn: Turn): Progress {
	return { trace: turn.trace ?? [], startedAt: turn.startedAt };
}

function lastStepAt(at: number, trace: readonly TraceStep[]) {
	return trace[trace.length - 1]?.at ?? at;
}

function Fault({
	fault,
	onRetry,
}: {
	fault: AttemptFault;
	onRetry: () => unknown;
}) {
	const copy = FAULT_COPY[fault];
	return (
		<Alert
			action={
				copy.retry && (
					<Button
						icon={RotateCwIcon}
						onClick={onRetry}
						size="small"
						type="fill"
					>
						{FAULT_EXIT_LABEL.retry}
					</Button>
				)
			}
			title={copy.title}
			type="secondary"
			variant="outlined"
		/>
	);
}

export function Note({
	notes: { says, choices },
	next,
	onAnswer,
}: {
	notes: TurnNotes;
	next: Turn | null;
	onAnswer: (answer: string) => unknown;
}) {
	if (!choices) return <p>{says}</p>;
	if (next) {
		const picked = choices.others.find((o) => o.label === next.said);
		return <AnsweredQuestion answer={picked?.label ?? null} question={says} />;
	}
	return (
		<Question
			onChoose={(key) => {
				const answer = answerAt(choices, Number(key));
				return answer && onAnswer(answer);
			}}
			options={[
				{ current: true, key: "1", label: choices.current },
				...choices.others.map((o, i) => ({
					description: o.detail,
					key: String(i + 2),
					label: o.label,
				})),
			]}
			question={says}
		/>
	);
}

/** 按 1-based 选项编号返回对应回答；1 号为当前已生效选项，返回 null。 */
export function answerAt(
	choices: NonNullable<TurnNotes["choices"]>,
	n: number,
): string | null {
	return choices.others[n - 2]?.label ?? null;
}

function discoveryFindings(d: DiscoveryTrace): string[] {
	if (d.kind === "overview")
		return d.streams.length > 0
			? d.streams.map(
					(s) =>
						`人才库中有${s.label}记录${s.first ? `，${s.first} 起` : "，还没有内容"}`,
				)
			: ["人才库中没有绩效、高潜这类记录"];
	if (d.kind === "values") return [valuesLine(d)];
	if (d.kind === "names") return d.found.map(findingLine);
	return ["这一项人才库中查不到"];
}

function valuesLine({
	values,
	suppressed = 0,
}: Extract<DiscoveryTrace, { kind: "values" }>) {
	if (values.length === 0)
		return suppressed > 0
			? "人才库中有记录，但写法太分散，每种只有一个人"
			: "人才库中没有取值";
	const more = suppressed > 0 ? "，另有写法各只有一个人" : "";
	return `${values.join("、")}${more}`;
}

function probeFindings(p: Probe): string[] {
	const problems = p.conditions.flatMap((c) =>
		c.people === null
			? [`${labelsInSentence([c])}：这样写搜不了`]
			: c.people === 0
				? [`人才库中没有符合「${c.label}」的人`]
				: [],
	);
	if (p.failed) problems.push("合起来没能查成，不代表没有人符合");
	if (p.tooBroad)
		problems.push(
			problems.length > 0
				? "合起来人太多，名单出不来"
				: "每一项都找得到，合起来人太多，名单出不来",
		);
	if (problems.length > 0) return problems;
	return [
		p.total === 0
			? "每一项都找得到，合起来没有人符合"
			: "每一项在人才库中都找得到",
	];
}

function issueLine({ kind, subject }: SubmitIssue): string {
	if (kind === "wording") return "有一条的说法要换成更直白的话";
	if (kind === "tooBroad" && subject === null)
		return "符合的人太多，名单出不来";
	if (kind === "unrunnable")
		return subject === null ? "合起来没能查成" : `「${subject}」这样写搜不了`;
	if (kind === "form" || subject === null) return "有的搜索条件没写完整";
	if (kind === "unfound") return `人才库中没有符合「${subject}」的人`;
	return `「${subject}」找出的太多，名单出不来`;
}

function findingLine({
	query,
	values,
	matched,
}: Extract<DiscoveryTrace, { kind: "names" }>["found"][number]) {
	if (values.length > 0)
		return `人才库中有「${query}」，包括${values.join("、")}`;
	return `人才库中${matched ? "有" : "没有"}「${query}」`;
}

function foundLine(f: FoundTrace): string[] {
	if (f.problem) return ["有的说法没能查成，不代表人才库中没有"];
	const names = f.top.join("、");
	const lines =
		f.phrases === 0
			? []
			: [
					f.phrases === f.top.length
						? `人才库中有${names}`
						: `人才库中有${names ? `${names}等` : ""} ${f.phrases} 种说法`,
				];
	if (f.descriptionMatched) lines.push("简历原文中也有相关表述");
	if (f.placeMatched) lines.push("部门或公司名中也有相关字样");
	return lines;
}

export function Process({
	steps,
	live,
	since,
}: {
	steps: readonly TraceStep[];
	live: boolean;
	since: number | null;
}) {
	const latest = steps.at(-1);
	const current = latest ? stepTitle(latest) : null;
	return (
		<ChatProcess
			count={`检索人才库 ${steps.length} 步`}
			current={current ? `${current.action} ${current.keyword}` : undefined}
			live={live}
			since={since}
			endedAt={latest?.at}
		>
			{steps.map((step, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: 只追加的步骤可能发生在同一毫秒
				<li key={i}>
					<StepRow step={step} />
				</li>
			))}
		</ChatProcess>
	);
}
export function stepFindings(step: TraceStep): string[] {
	switch (step.tool) {
		case "find": {
			const lines = new Set(step.found.flatMap(foundLine));
			return lines.size > 0 ? [...lines] : ["人才库中没有找到这样的说法"];
		}
		case "discover":
			return discoveryFindings(step.discovery);
		case "probe":
			return probeFindings(step.probe);
		case "submit":
			return step.issues.map(issueLine);
		default:
			return [];
	}
}

function StepRow({ step }: { step: TraceStep }) {
	const { action, keyword } = stepTitle(step);
	return (
		<Accordion
			items={[
				{
					children: (
						<div className="flex flex-col gap-2 py-2">
							{stepFindings(step).map((line) => (
								<Text
									as="p"
									className="tabular-nums"
									key={line}
									size="xs"
									type="tertiary"
								>
									{line}
								</Text>
							))}
							<Divider className="mt-2 mb-0" dashed />
						</div>
					),
					key: "step",
					title: (
						<span className="flex min-w-0 items-center gap-1.5">
							<StatusCell live={false} />
							<span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap py-px text-fg-tertiary">
								<span className="shrink-0">{action}</span>
								<Text code ellipsis size="xs" type="tertiary">
									{keyword}
								</Text>
							</span>
						</span>
					),
				},
			]}
		/>
	);
}
