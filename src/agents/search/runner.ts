import "@tanstack/react-start/server-only";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import { companyFacts, streamFacts } from "#/capabilities/search/discover";
import { historyLines } from "#/capabilities/search/history";
import {
	type Reader,
	type RecordStep,
	reader,
} from "#/capabilities/search/reading";
import { vocabulary } from "#/capabilities/search/search";
import { queryOfSpec } from "#/capabilities/search/spec";
import type { TraceStep } from "#/capabilities/search/trace";
import {
	appendStep,
	claimedTurn,
	failAttempt,
	HEARTBEAT_MS,
	loadThread,
	renewAttempt,
	type Settled,
	settleAttempt,
} from "#/capabilities/search/turn-store";
import { endpointFault } from "#/platform/ai/endpoint";
import { profileConfigured } from "#/platform/ai/router";
import type { SearchTurn } from "#/platform/db/schema";
import { judgeSegments } from "./judge";
import { ScoreUnavailable, scoreEvidence } from "./scoring";
import { agentTools } from "./tools";
import { UnansweredError, understand } from "./understand";

/**
 * 一次 AI 搜索的处理：理解这句需求、读经历下结论、评分。记录与归属核验交给搜索记录层，
 * 本处只编排模型调用；任何一步都不在事务或语料写者锁内调模型。
 */
/** 发起方可以中途停下这次处理（记为已停止、可重试），并逐步收到对用户的进度说法。 */
export type TurnWatch = {
	signal?: AbortSignal;
	onStep?: (step: TraceStep) => void;
};

export async function processTurn(
	turnId: string,
	attempt: string,
	watch: TurnWatch = {},
) {
	let fault: AttemptFault | null;
	const replaced = new AbortController();
	const stop = () => replaced.abort();
	watch.signal?.addEventListener("abort", stop, { once: true });
	if (watch.signal?.aborted) stop();
	const stopBeating = keepAlive(turnId, attempt, replaced);
	try {
		fault = await performAttempt(turnId, attempt, replaced, watch.onStep);
		if (fault === null && watch.signal?.aborted) fault = "stopped";
	} catch (error) {
		console.error(`AI 处理查询失败（记录 ${turnId}）：`, error);
		fault = faultOf(error);
	} finally {
		watch.signal?.removeEventListener("abort", stop);
		await stopBeating();
	}
	if (!fault) return;
	try {
		await failAttempt(turnId, attempt, fault);
	} catch (error) {
		console.error(`AI 处理查询的失败原因没能写入（记录 ${turnId}）：`, error);
	}
}

function keepAlive(turnId: string, attempt: string, replaced: AbortController) {
	let beating: Promise<void> | null = null;
	const beat = () => {
		beating ??= renewAttempt(turnId, attempt)
			.then(
				(owned) => {
					if (!owned) replaced.abort();
				},
				(error) => {
					console.error(`AI 处理续租失败（记录 ${turnId}）：`, error);
				},
			)
			.finally(() => {
				beating = null;
			});
	};
	beat();
	const timer = setInterval(beat, HEARTBEAT_MS);
	return async () => {
		clearInterval(timer);
		await beating;
	};
}

async function performAttempt(
	turnId: string,
	attempt: string,
	replaced: AbortController,
	onStep: TurnWatch["onStep"],
): Promise<AttemptFault | null> {
	if (!profileConfigured("understanding")) return "unconfigured";
	const row = await claimedTurn(turnId, attempt);
	if (!row) return null;
	const record: RecordStep = async (step, persist) => {
		const written = await appendStep(row, attempt, step, persist);
		if (!written) {
			replaced.abort();
			replaced.signal.throwIfAborted();
		}
		onStep?.(step);
	};
	const reading = reader({
		rootTurnId: row.rootTurnId,
		record,
		judge: judgeSegments,
	});
	let settled: Settled;
	try {
		settled =
			row.rawText !== null
				? await understandTurn(
						row,
						row.rawText,
						record,
						reading,
						replaced.signal,
					)
				: {};
		const spec = settled.spec ?? row.spec;
		if (spec) {
			const query = queryOfSpec(spec);
			const read = await reading.read(query, replaced.signal);
			if (read.kind === "read") {
				try {
					await scoreEvidence(query, row.rootTurnId, record, replaced.signal);
				} catch (error) {
					if (!(error instanceof ScoreUnavailable)) throw error;
					await record({ at: Date.now(), tool: "score", unavailable: true });
				}
			}
		}
	} catch (error) {
		if (replaced.signal.aborted) return null;
		throw error;
	}
	await settleAttempt(turnId, attempt, settled);
	return null;
}

async function understandTurn(
	row: SearchTurn,
	rawText: string,
	record: RecordStep,
	reading: Reader,
	replaced: AbortSignal,
): Promise<Settled> {
	const earlier = ((await loadThread(row.ownerId, row.id)) ?? []).filter(
		(turn) => turn.id !== row.id,
	);
	const past = earlier.flatMap((turn) =>
		turn.spec
			? [
					{
						said: turn.said,
						conditions: queryOfSpec(turn.spec).conditions,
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
	const { query, notes } = await understand(
		rawText,
		{ vocab, streams, company, history: historyLines(past) },
		agentTools({ base, record, rootTurnId: row.rootTurnId, reading }),
		replaced,
	);
	return { spec: { query }, notes };
}

function faultOf(error: unknown): AttemptFault {
	const fault = endpointFault(error);
	if (fault) return fault;
	if (error instanceof UnansweredError) return "unanswered";
	return "broken";
}
