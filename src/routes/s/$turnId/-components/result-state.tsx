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
import type { QueryCondition, SearchSpec } from "#/kernel/search/query";
import type { Listing } from "#/kernel/search/result";
import type { Composer } from "../../../-components/mode-select";
import {
	ELAPSED_SHOW_AFTER_MS,
	lasting,
	useElapsed,
} from "../../../-lib/elapsed";
import { useSignedInCheck } from "../../../-lib/viewer";
import {
	type EmptyNext,
	emptyState,
	type NoListReason,
} from "../-lib/empty-state";
import type { ListWait, SearchPhase } from "../-lib/nav-phase";
import type { TurnVerification } from "../-lib/turn-verify";
import type { View } from "../-lib/view-params";

const ORDER_LABEL: Record<Listing["order"], string> = {
	evidence: "按匹配度排序",
	person: "默认顺序",
};

export function ResultHeader({
	wait,
	listed,
}: {
	wait: ListWait | null;
	/** 名单还没出来时没有人数可说。 */
	listed: Pick<Listing, "order" | "total"> | null;
}) {
	return (
		<p className="flex min-w-0 items-center gap-1" role="status">
			{!wait && listed && (
				<>
					<span className="tabular-nums">{listed.total.toLocaleString()}</span>
					{` 人 · ${ORDER_LABEL[listed.order]}`}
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
}: {
	reason: NoListReason;
	spec: SearchSpec;
	composer: Composer;
	onChange: (next: Partial<View>) => void;
	onReviseQuery: (next: QueryCondition[]) => unknown;
	onEditQuery: (example?: string) => void;
	onSay?: (text: string) => unknown;
}) {
	const { title, hint, next, also } = emptyState(reason, {
		composer,
		conditions: spec.conditions,
		onChange,
		onReviseQuery,
		onSay,
	});
	const button = (to: EmptyNext, type: "primary" | "default" | "text") => (
		<Button
			onClick={to.kind === "act" ? to.onClick : () => onEditQuery(to.example)}
			type={type}
		>
			{to.kind === "act" ? to.label : SAY_LABEL[composer]}
		</Button>
	);
	const primary = next?.kind === "act" && reason.kind !== "filtered";
	return (
		<Empty
			action={
				<>
					{next && button(next, primary ? "primary" : "default")}
					{also && button(also, "text")}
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

const CONTINUE = "继续搜索";

const pendingPeople = (n: number) =>
	`还有 ${n.toLocaleString()} 人尚未确认是否符合要求。`;

export function RefreshNotice({
	busy,
	retry,
}: {
	busy: boolean;
	retry: () => void;
}) {
	useSignedInCheck();
	return (
		<div
			className="flex items-center gap-x-1 text-fg-secondary text-sm"
			role="status"
		>
			{busy ? "正在更新名单…" : "名单未能更新。"}
			{!busy && (
				<Button onClick={retry} size="small" type="text">
					刷新名单
				</Button>
			)}
		</div>
	);
}

export function VerificationNote({
	verification,
	unread,
	pendingScores,
}: {
	verification: TurnVerification;
	unread: number;
	pendingScores: number;
}) {
	const { available, busy, progress, problem, verifyMore } = verification;
	if (!busy && !unread && !pendingScores) return null;
	const message = unread
		? pendingPeople(unread)
		: `还有 ${pendingScores.toLocaleString()} 人的加分项尚未评完。`;
	return (
		<div className="mt-1 flex flex-wrap items-center gap-x-1 text-fg-tertiary text-xs">
			<span className="tabular-nums" role="status">
				{busy ? verifyingText(progress) : message}
				{!busy && !available && "AI 服务还没有开通。"}
				{!busy && problem === "notStarted" && "暂时无法继续搜索。"}
			</span>
			{!busy && available && (
				<Button onClick={verifyMore} size="small" type="text">
					{CONTINUE}
				</Button>
			)}
		</div>
	);
}

export function NobodyYet({
	verification,
	waiting,
	unread,
}: {
	verification?: TurnVerification;
	waiting: boolean;
	unread: number;
}) {
	if (!verification?.available)
		return (
			<Empty
				action={
					<Button render={<Link search={{ mode: "keyword" }} to="/" />}>
						{FAULT_EXIT_LABEL.keyword}
					</Button>
				}
				size="large"
				description="这次搜索要读过经历才能列出人选，AI 服务还没有开通。可以先用关键词搜索，或联系管理员。"
				icon={MessageSquareWarningIcon}
				title="现在不能核验经历"
			/>
		);
	if (!verification.busy && !waiting)
		return (
			<Empty
				action={
					<Button onClick={verification.verifyMore} type="primary">
						{CONTINUE}
					</Button>
				}
				size="large"
				description={pendingPeople(unread)}
				icon={SearchXIcon}
				title={verification.problem ? "暂时无法继续搜索" : "还有人选待确认"}
			/>
		);
	return (
		<div aria-busy="true" role="status">
			<Empty
				size="large"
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
