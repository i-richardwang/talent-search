import "@tanstack/react-start/server-only";
import type { AttemptFault } from "#/capabilities/search/attempt-fault";
import { queryOfSpec } from "#/capabilities/search/compile";
import { companyFacts, streamFacts } from "#/capabilities/search/discover";
import { historyLines } from "#/capabilities/search/history";
import { vocabulary } from "#/capabilities/search/search";
import {
	appendStep,
	claimedTurn,
	failAttempt,
	loadThread,
	settleAttempt,
} from "#/capabilities/search/turn-store";
import type { TraceStep } from "#/kernel/search/trace";
import { endpointFault } from "#/platform/ai/endpoint";
import { profileConfigured } from "#/platform/ai/router";
import type { SearchTurn } from "#/platform/db/schema";
import { agentTools } from "./tools";
import { UnansweredError, understand } from "./understand";

export type TurnWatch = {
	signal?: AbortSignal;
	onStep?: (step: TraceStep) => void;
};

export async function processTurn(
	turnId: string,
	attempt: string,
	watch: TurnWatch = {},
) {
	const signal = watch.signal;
	try {
		const row = await claimedTurn(turnId, attempt);
		if (!row || row.rawText === null) return false;
		signal?.throwIfAborted();
		if (!profileConfigured("understanding")) {
			await failAttempt(turnId, attempt, "unconfigured");
			return false;
		}
		const record = async (step: TraceStep) => {
			signal?.throwIfAborted();
			if (!(await appendStep(row, attempt, step)))
				throw new Error("搜索已被取代");
			watch.onStep?.(step);
		};
		const settled = await understandTurn(row, row.rawText, record, signal);
		signal?.throwIfAborted();
		return await settleAttempt(turnId, attempt, settled);
	} catch (error) {
		await failAttempt(
			turnId,
			attempt,
			signal?.aborted ? "stopped" : faultOf(error),
		).catch(() => console.error("无法记录搜索编译失败", turnId));
		return false;
	}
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
		agentTools({ base, record, rootTurnId: row.rootTurnId }),
		signal,
	);
	return { spec: { query }, notes };
}

function faultOf(error: unknown): AttemptFault {
	const fault = endpointFault(error);
	if (fault) return fault;
	if (error instanceof UnansweredError) return "unanswered";
	return "broken";
}
