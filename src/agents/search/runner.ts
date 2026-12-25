import "@tanstack/react-start/server-only";
import { companyFacts, streamFacts } from "#/capabilities/search/discover";
import { historyLines } from "#/capabilities/search/history";
import { vocabulary } from "#/capabilities/search/search";
import {
	type CompileState,
	compilableTurn,
	compileFault,
	compileState,
	failCompile,
	loadThread,
	restartTurn,
	settleCompile,
} from "#/capabilities/search/turn-store";
import { errorTrace } from "#/kernel/errors";
import { isTerminalEvent, type RunEvent } from "#/kernel/run";
import type { AttemptFault } from "#/kernel/search/attempt-fault";
import type { TraceStep } from "#/kernel/search/trace";
import type { CompileStreamEvent } from "#/kernel/search/turn";
import { endpointFault } from "#/platform/ai/endpoint";
import { profileConfigured } from "#/platform/ai/router";
import {
	appendRunEvent,
	followRun,
	type HeldRun,
	holdRun,
	type RunRow,
	requestCancelRun,
} from "#/platform/db/run";
import type { SearchTurn } from "#/platform/db/schema";
import { agentTools } from "./tools";
import { UnansweredError, understand } from "./understand";

export type TurnWatch = {
	signal?: AbortSignal;
	onStep?: (step: TraceStep) => void;
};

const COMPILE = "search_compile";
/** 理解一句话的步骤不多：成批落库的间隔短一些，别的实例上的订阅方跟得紧。 */
const STEP_FLUSH_MS = 100;

/**
 * 接手一次已提交的理解运行并跑完：每一步记成运行事件，结束时条件与运行状态一起落定。
 * 停止来自运行的取消请求（别的实例上点的也算）或调用方的 signal。
 */
export function launchCompile(
	compile: RunRow,
	watch: TurnWatch = {},
): Promise<boolean> {
	return processTurn(holdRun(compile, { flushMs: STEP_FLUSH_MS }), watch);
}

async function processTurn(run: HeldRun, watch: TurnWatch): Promise<boolean> {
	const signal = watch.signal
		? AbortSignal.any([run.signal, watch.signal])
		: run.signal;
	const trace: TraceStep[] = [];
	try {
		const row = await compilableTurn(run.subjectId);
		if (!row || row.rawText === null) {
			await failCompile(run, "broken");
			return false;
		}
		signal.throwIfAborted();
		if (!profileConfigured("understanding")) {
			await failCompile(run, "unconfigured");
			return false;
		}
		const record = async (step: TraceStep) => {
			signal.throwIfAborted();
			trace.push(step);
			appendRunEvent(run.id, "step", step);
			watch.onStep?.(step);
		};
		const settled = await understandTurn(row, row.rawText, record, signal);
		signal.throwIfAborted();
		return await settleCompile(run, settled, trace);
	} catch (error) {
		const fault = faultOf(error, signal);
		if (fault !== "stopped")
			console.error("搜索理解未完成", {
				turnId: run.subjectId,
				runId: run.id,
				fault,
				...(fault === "broken" && { error: errorTrace(error) }),
			});
		await failCompile(run, fault).catch(() =>
			console.error("无法记录搜索编译失败", run.subjectId),
		);
		return false;
	}
}

/** 重新理解没完成的这一轮，后台跑；正在理解或已理解完时不动。 */
export async function retryCompile(owner: string, turnId: string) {
	const compile = await restartTurn(owner, turnId);
	if (compile) void launchCompile(compile);
	return Boolean(compile);
}

export function stopCompile(owner: string, turnId: string) {
	return requestCancelRun({ kind: COMPILE, subjectId: turnId, ownerId: owner });
}

function streamEvent(event: RunEvent): CompileStreamEvent | null {
	if (event.type === "step")
		return { type: "step", step: event.payload as TraceStep };
	if (event.type === "done") return { type: "settled" };
	if (!isTerminalEvent(event.type)) return null;
	const { fault, error } = (event.payload ?? {}) as {
		fault?: AttemptFault;
		error?: string | null;
	};
	return {
		type: "failed",
		fault:
			fault ??
			(event.type === "stopped" ? "stopped" : compileFault(error ?? null)),
	};
}

/**
 * 订阅本人一轮搜索的理解进度：afterSeq 之后的每一步与最后的结果（settled / failed）。
 * 已经理解完的直接给 settled；别人的搜索返回 null。
 */
export async function followCompile(
	owner: string,
	turnId: string,
): Promise<
	| ((
			afterSeq: number,
			onEvent: (seq: number, event: CompileStreamEvent) => void,
			signal: AbortSignal,
	  ) => Promise<void>)
	| null
> {
	const state: CompileState | null = await compileState(owner, turnId);
	if (!state) return null;
	return async (afterSeq, onEvent, signal) => {
		if (state.settled) return onEvent(afterSeq + 1, { type: "settled" });
		if (!state.run)
			return onEvent(afterSeq + 1, { type: "failed", fault: "broken" });
		await followRun(
			state.run.id,
			afterSeq,
			(event) => {
				const wire = streamEvent(event);
				if (wire) onEvent(event.seq, wire);
			},
			signal,
		);
	};
}

async function understandTurn(
	row: SearchTurn,
	rawText: string,
	record: (step: TraceStep) => Promise<void>,
	signal?: AbortSignal,
) {
	const earlier = ((await loadThread(row.ownerId, row.id)) ?? []).filter(
		(turn) => turn.id !== row.id,
	);
	const past = earlier.flatMap((turn) =>
		turn.spec
			? [
					{
						said: turn.said,
						conditions: turn.spec.conditions,
						notes: turn.notes,
					},
				]
			: [],
	);
	const base = past.at(-1)?.conditions ?? [];

	// 词表读取与模型调用不共用数据库快照，避免长时间等待模型响应时占用连接池连接
	const scope = { chain: row.rootTurnId };
	const [vocab, streams, company] = await Promise.all([
		vocabulary(scope),
		streamFacts(scope),
		companyFacts(scope),
	]);
	return understand(
		rawText,
		{ vocab, streams, company, history: historyLines(past) },
		agentTools({
			base,
			record,
			rootTurnId: row.rootTurnId,
			privateTerms: row.privateTerms,
			said: [rawText, ...past.flatMap((turn) => turn.said ?? [])],
		}),
		signal,
	);
}

/** 助手发起的搜索，signal 里还带着助手那一轮的总时限：到点是超时，不是用户点了停止。 */
function faultOf(error: unknown, signal: AbortSignal): AttemptFault {
	if (signal.aborted) return endpointFault(signal.reason) ?? "stopped";
	const fault = endpointFault(error);
	if (fault) return fault;
	if (error instanceof UnansweredError) return "unanswered";
	return "broken";
}
