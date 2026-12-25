import "@tanstack/react-start/server-only";
import { failureMessage } from "#/capabilities/errors";
import {
	attachCopilotSearch,
	beginCopilotTurn,
	finishCopilotTurn,
	visibleCopilotEvent,
} from "#/capabilities/workspace/sessions";
import { RUN_INTERRUPTED } from "#/kernel/run";
import {
	appendCopilotText,
	type CopilotReply,
	type CopilotResume,
	type CopilotStreamEvent,
	type CopilotTurnInput,
	copilotEventOf,
	cutReply,
	foldCopilotEvents,
	interruptReply,
	type SettledReply,
	settleReply,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import {
	appendRunEvent,
	finishRun,
	followRun,
	type HeldRun,
	holdRun,
	latestRun,
	RunShutdown,
	requestCancelRun,
} from "#/platform/db/run";
import { runCopilotTurn } from "./copilot";

const COPILOT = "copilot";
/** 正文按这个间隔攒成一段再记成事件：逐字落库太碎，间隔再长页面上就不连贯。 */
const TEXT_CHUNK_MS = 100;
/** 停止后等回复收尾的上限；持有它的实例在别处时靠续租发现取消，最多要等一个心跳。 */
const STOP_WAIT_MS = 15_000;

type Follow = (
	afterSeq: number,
	onEvent: (seq: number, event: CopilotStreamEvent) => void,
	signal: AbortSignal,
) => Promise<void>;

/** 发一句话并在后台开始回复；返回的 follow 从头订阅这次回复的事件。 */
export async function startCopilotRun(
	actor: Actor,
	input: CopilotTurnInput,
	userText: string,
) {
	const begun = await beginCopilotTurn(actor, {
		sessionId: input.sessionId,
		userText,
		searchRootId: input.searchRootId,
	});
	const run = holdRun(begun.run);
	const done = execute(actor, run, input, begun.userMessageId);
	return {
		session: begun.session,
		userMessageId: begun.userMessageId,
		follow: followOf(actor, run.id),
		done,
	};
}

/** 停下来的原因：用户点的就是已停止，服务自己要退出则按中断说，请用户重试。 */
function stoppedReply(reply: CopilotReply, signal: AbortSignal): SettledReply {
	return signal.reason instanceof RunShutdown
		? interruptReply(reply)
		: cutReply(reply, "stopped", "已停止");
}

async function execute(
	actor: Actor,
	run: HeldRun,
	input: CopilotTurnInput,
	userMessageId: number,
) {
	const { signal } = run;
	let reply = foldCopilotEvents([]);
	let chunk: Pick<CopilotReply, "text" | "refs"> = { text: "" };
	let chunkTimer: ReturnType<typeof setTimeout> | null = null;
	const emit = (event: CopilotStreamEvent) => {
		if (!signal.aborted) appendRunEvent(run.id, event.type, event);
	};
	const flushText = () => {
		if (chunkTimer) clearTimeout(chunkTimer);
		chunkTimer = null;
		if (chunk.text) emit({ type: "text", ...chunk });
		chunk = { text: "" };
	};

	let attaching: Promise<unknown> = Promise.resolve();
	const attach = (turnId: string) => {
		attaching = attaching
			.then(() => attachCopilotSearch(actor, run.subjectId, turnId))
			.catch(() => console.error("未能把搜索挂到对话名下"));
	};

	let failure: string | null = null;
	let resume: CopilotResume | undefined;
	let settled: SettledReply;
	try {
		const result = await runCopilotTurn(actor, input, {
			signal,
			onEvent(event) {
				if (signal.aborted) return;
				const started = reply.searches.length;
				reply = foldCopilotEvents([event], reply);
				if (event.type === "text") {
					chunk = appendCopilotText(chunk, event);
					chunkTimer ??= setTimeout(flushText, TEXT_CHUNK_MS);
					return;
				}
				flushText();
				emit(event);
				if (event.type === "search" && reply.searches.length > started)
					attach(event.search.turnId);
			},
		});
		signal.throwIfAborted();
		resume = result.resume;
		settled = settleReply(reply, {
			status: "done",
			text: result.reply,
			refs: result.refs,
			proposal: result.proposal,
		});
	} catch (error) {
		if (signal.aborted) settled = stoppedReply(reply, signal);
		else {
			failure = failureMessage(error);
			settled = cutReply(reply, "failed", failure);
		}
	}
	flushText();
	await attaching;
	try {
		await finishCopilotTurn(actor, run, settled, failure, {
			userMessageId,
			resume,
		});
	} catch (error) {
		await finishFailed(actor, run, reply, failureMessage(error));
	}
}

/** 定稿没能写下：换成一条没完成的消息再写一次；仍写不下就按中断记，过程事件留着，下次发话时据此补记。 */
async function finishFailed(
	actor: Actor,
	run: HeldRun,
	reply: CopilotReply,
	reason: string,
) {
	try {
		await finishCopilotTurn(
			actor,
			run,
			cutReply(reply, "failed", reason),
			reason,
		);
	} catch {
		await finishRun(run.id, {
			status: "failed",
			error: RUN_INTERRUPTED,
			payload: { type: "interrupted" } satisfies CopilotStreamEvent,
		});
	}
}

function followOf(actor: Actor, runId: string): Follow {
	return async (afterSeq, onEvent, signal) => {
		// 运行总线同步广播；按序完成可见性检查后再推进页面收到的事件编号。
		const failed = new AbortController();
		const stop = AbortSignal.any([signal, failed.signal]);
		let pending = Promise.resolve();
		await followRun(
			runId,
			afterSeq,
			(event) => {
				const wire = copilotEventOf(event);
				if (!wire) return;
				pending = pending
					.then(async () => {
						if (stop.aborted) return;
						const visible = await visibleCopilotEvent(actor, wire);
						if (!stop.aborted) onEvent(event.seq, visible);
					})
					.catch(() => failed.abort());
			},
			stop,
		);
		await pending;
		failed.signal.throwIfAborted();
	};
}

/** 订阅本人一段对话最近一次回复的事件；没有回复过或不是本人的对话为 null。 */
export async function followCopilotRun(
	actor: Actor,
	sessionId: string,
): Promise<Follow | null> {
	const run = await latestRun(COPILOT, sessionId);
	return run && run.ownerId === actor.id ? followOf(actor, run.id) : null;
}

/** 停止本人一段对话正在进行的回复，等它收尾。回复在别的实例上跑也停得下来。 */
export async function stopCopilotRun(actor: Actor, sessionId: string) {
	const run = await latestRun(COPILOT, sessionId);
	if (!run || run.ownerId !== actor.id) return false;
	const requested = await requestCancelRun({
		kind: COPILOT,
		subjectId: sessionId,
		ownerId: actor.id,
	});
	if (requested)
		await followRun(run.id, 0, () => {}, AbortSignal.timeout(STOP_WAIT_MS));
	return requested;
}
