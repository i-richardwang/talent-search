import { Link } from "@tanstack/react-router";
import {
	BookOpenCheckIcon,
	MessageSquareWarningIcon,
	RotateCwIcon,
	SearchXIcon,
} from "lucide-react";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Text } from "#/components/ui/text";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import {
	FAULT_COPY,
	FAULT_EXIT_LABEL,
	faultExits,
} from "#/kernel/search/attempt-fault";
import type { EmptyReason } from "#/kernel/search/empty";
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type { SearchOutcome } from "#/kernel/search/result";
import type { Composer } from "../../../-components/mode-select";
import {
	ELAPSED_SHOW_AFTER_MS,
	lasting,
	useElapsed,
} from "../../../-lib/elapsed";
import {
	emptyState,
	excludedLabel,
	VERIFY_MORE,
	VERIFY_RETRY,
} from "../-lib/empty-state";
import type { ListWait, SearchPhase } from "../-lib/nav-phase";
import type { TurnVerification } from "../-lib/turn-verify";
import type { View } from "../-lib/view-params";

const ORDER_LABEL: Record<SearchOutcome["order"], string> = {
	evidence: "按匹配度排序",
	person: "默认顺序",
};

export function ResultHeader({
	wait,
	order,
	total,
	excluded = false,
}: {
	wait: ListWait | null;
	order: SearchOutcome["order"];
	total: number;
	/** 列的是核验后不符的人。 */
	excluded?: boolean;
}) {
	return (
		<p className="flex min-w-0 items-center gap-1" role="status">
			{!wait && (
				<>
					<span className="tabular-nums">{total.toLocaleString()}</span>
					{excluded ? " 人不符" : ` 人 · ${ORDER_LABEL[order]}`}
				</>
			)}
			{wait && (
				<Waiting key={wait.phase} phase={wait.phase} since={wait.since} />
			)}
		</p>
	);
}

const SAY_LABEL: Record<Composer, string> = {
	sentence: "去补充一句",
	keyword: "去添加条件",
};

export function NoResults({
	reason,
	spec,
	composer,
	onChange,
	onReviseQuery,
	onEditQuery,
	onSay,
	onVerifyMore,
}: {
	reason: EmptyReason;
	spec: SearchSpec;
	composer: Composer;
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onEditQuery: (example?: string) => void;
	onSay?: (text: string) => unknown;
	onVerifyMore?: () => unknown;
}) {
	const { title, hint, next, also } = emptyState(reason, {
		composer,
		conditions: spec.conditions,
		onChange,
		onReviseQuery,
		onSay,
		onVerifyMore,
	});
	return (
		<Empty
			action={
				<>
					{next &&
						(next.kind === "act" ? (
							<Button
								onClick={next.onClick}
								type={reason.kind === "filtered" ? "default" : "primary"}
							>
								{next.label}
							</Button>
						) : (
							<Button onClick={() => onEditQuery(next.example)}>
								{SAY_LABEL[composer]}
							</Button>
						))}
					{also && (
						<Button onClick={also.onClick} type="text">
							{also.label}
						</Button>
					)}
				</>
			}
			size="large"
			description={hint}
			icon={SearchXIcon}
			title={title}
		/>
	);
}

export function ListFailed({
	fault,
	onRetry,
}: {
	fault: AttemptFault;
	onRetry: () => unknown;
}) {
	const copy = FAULT_COPY[fault];
	const exits = faultExits(fault);
	return (
		<Empty
			action={
				exits.length > 0 &&
				exits.map((exit) =>
					exit === "retry" ? (
						<Button
							icon={RotateCwIcon}
							key={exit}
							onClick={onRetry}
							type="primary"
						>
							{FAULT_EXIT_LABEL[exit]}
						</Button>
					) : (
						<Button
							key={exit}
							render={<Link search={{ mode: "keyword" }} to="/" />}
							type="text"
						>
							{FAULT_EXIT_LABEL[exit]}
						</Button>
					),
				)
			}
			size="large"
			description={copy.hint}
			icon={MessageSquareWarningIcon}
			title={copy.title}
		/>
	);
}

export function verifyingText(progress: TurnVerification["progress"]) {
	return progress
		? `正在核验经历 ${progress.done}/${progress.total}…`
		: "正在核验经历…";
}

/** 有候选人、但还没有一个确认下来：在核验、没核验完，或现在不能核验。 */
export function NobodyYet({
	verification,
	waiting,
	excluded,
	onExcluded,
}: {
	verification?: TurnVerification;
	/** 正在换成另一份名单：为旧名单停下的核验不算失败。 */
	waiting: boolean;
	/** 已经确认不符的人数，以及去看他们。 */
	excluded: number;
	onExcluded: () => unknown;
}) {
	const toExcluded = excluded > 0 && (
		<Button onClick={onExcluded} type="text">
			{excludedLabel(excluded)}
		</Button>
	);
	if (!verification?.available)
		return (
			<Empty
				action={
					<>
						<Button render={<Link search={{ mode: "keyword" }} to="/" />}>
							{FAULT_EXIT_LABEL.keyword}
						</Button>
						{toExcluded}
					</>
				}
				size="large"
				description="这次搜索要读过经历才能列出人选，AI 服务还没有开通。可以先用关键词搜索，或联系管理员。"
				icon={MessageSquareWarningIcon}
				title="现在不能核验经历"
			/>
		);
	if (verification.failed && !waiting)
		return (
			<Empty
				action={
					<>
						<Button
							icon={RotateCwIcon}
							onClick={verification.retry}
							type="primary"
						>
							{VERIFY_RETRY}
						</Button>
						{verification.hasMore && (
							<Button onClick={verification.verifyMore}>{VERIFY_MORE}</Button>
						)}
						{toExcluded}
					</>
				}
				size="large"
				description={
					verification.hasMore
						? "多半是网络或服务器的临时问题。可以重试没看完的人，也可以先接着看后面的人。"
						: "多半是网络或服务器的临时问题，重试会从没看完的人接着看。"
				}
				icon={MessageSquareWarningIcon}
				title="还有人没核验完"
			/>
		);
	return (
		<div aria-busy="true" role="status">
			<Empty
				size="large"
				action={toExcluded}
				description="确认符合的人会陆续出现在这里。"
				icon={BookOpenCheckIcon}
				title={<Text shiny>{verifyingText(verification.progress)}</Text>}
			/>
		</div>
	);
}

const PHASE_TEXT: Record<SearchPhase, string> = {
	understanding: "正在理解你的需求…",
	searching: "正在搜索…",
};

function Waiting({
	phase,
	since,
}: {
	phase: SearchPhase;
	since: number | null;
}) {
	const elapsed = useElapsed(since);
	return (
		<>
			<Text shiny>{PHASE_TEXT[phase]}</Text>
			{elapsed >= ELAPSED_SHOW_AFTER_MS && (
				<Text className="tabular-nums" type="tertiary">
					（{lasting(elapsed)}）
				</Text>
			)}
		</>
	);
}
