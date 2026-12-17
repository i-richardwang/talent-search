import { Link } from "@tanstack/react-router";
import {
	MessageSquareWarningIcon,
	RotateCwIcon,
	SearchXIcon,
} from "lucide-react";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import {
	FAULT_COPY,
	FAULT_EXIT_LABEL,
	faultExits,
} from "#/capabilities/search/attempt-fault";
import { queryOfSpec } from "#/capabilities/search/compile";
import type { EmptyReason } from "#/capabilities/search/empty";
import type { SearchOutcome } from "#/capabilities/search/result";
import type { SearchMode } from "#/capabilities/search/turn-store";
import { Button } from "#/components/ui/button";
import { Empty } from "#/components/ui/empty";
import { Text } from "#/components/ui/text";
import type { QueryCondition } from "#/kernel/search/query";
import type { SearchSpec } from "#/kernel/search/spec";
import {
	ELAPSED_SHOW_AFTER_MS,
	lasting,
	useElapsed,
} from "../../../-lib/elapsed";
import { emptyState } from "../-lib/empty-state";
import type { ListWait, SearchPhase } from "../-lib/nav-phase";
import type { View } from "../-lib/view-params";

const ORDER_LABEL: Record<SearchOutcome["order"], string> = {
	evidence: "按匹配度排序",
	person: "默认顺序",
};

export function ResultHeader({
	wait,
	order,
	total,
}: {
	wait: ListWait | null;
	order: SearchOutcome["order"];
	total: number;
}) {
	const counted = !wait || (wait.list === "keep" && total > 0);
	return (
		<p className="flex min-w-0 items-center gap-1" role="status">
			{counted && (
				<>
					<span className="tabular-nums">{total.toLocaleString()}</span>
					{` 人 · ${ORDER_LABEL[order]}`}
				</>
			)}
			{counted && wait && " · "}
			{wait && (
				<Waiting key={wait.phase} phase={wait.phase} since={wait.since} />
			)}
		</p>
	);
}

const SAY_LABEL: Record<SearchMode, string> = {
	conversation: "去补充一句",
	keyword: "去改关键词",
};

export function NoResults({
	reason,
	spec,
	mode,
	onChange,
	onReviseQuery,
	onEditQuery,
	onSay,
	onContinue,
}: {
	reason: EmptyReason;
	spec: SearchSpec;
	mode: SearchMode;
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onEditQuery?: (example?: string) => void;
	onSay?: (text: string) => unknown;
	onContinue?: () => unknown;
}) {
	const { title, hint, next } = emptyState(reason, {
		mode,
		conditions: queryOfSpec(spec).conditions,
		onChange,
		onContinue,
		onReviseQuery,
		onSay,
		canSay: onEditQuery !== undefined,
	});
	return (
		<Empty
			action={
				next &&
				(next.kind === "act" ? (
					<Button
						onClick={next.onClick}
						type={reason.kind === "filtered" ? "default" : "primary"}
					>
						{next.label}
					</Button>
				) : (
					<Button onClick={() => onEditQuery?.(next.example)}>
						{SAY_LABEL[mode]}
					</Button>
				))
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

const PHASE_TEXT: Record<SearchPhase, string> = {
	understanding: "正在理解你的需求…",
	searching: "正在搜索…",
	completing: "正在补充符合条件的人…",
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
