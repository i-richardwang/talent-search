import "@tanstack/react-start/server-only";
import { failureMessage } from "#/capabilities/errors";
import {
	beginCopilotTurn,
	COPILOT_INTERRUPTED,
	finishCopilotTurn,
	saveCopilotProgress,
} from "#/capabilities/workspace/sessions";
import { isTerminalEvent, type RunEvent } from "#/kernel/run";
import {
	type CopilotActivity,
	type CopilotSearch,
	type CopilotStreamEvent,
	type CopilotTurnInput,
	type CopilotTurnResult,
	upsertSearch,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import {
	appendRunEvent,
	finishRun,
	followRun,
	type HeldRun,
	holdRun,
	latestRun,
	requestCancelRun,
} from "#/platform/db/run";
import { runCopilotTurn } from "./copilot";

const COPILOT = "copilot";
/** 正文按这个间隔攒成一段再记成事件：逐字落库太碎，间隔再长页面上就不连贯。 */
const TEXT_CHUNK_MS = 100;
/** 回复途中把进度存进消息的间隔：进程中途没了最多丢这么久的进度。 */
const PROGRESS_SAVE_MS = 1_500;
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
	const done = execute(actor, run, begun.assistantMessageId, input);
	return { session: begun.session, follow: followOf(run.id), done };
}

async function execute(
	actor: Actor,
	run: HeldRun,
	messageId: number,
	input: CopilotTurnInput,
) {
	const sessionId = run.subjectId;
	const snapshot = {
		text: "",
		activities: new Map<string, CopilotActivity>(),
		searches: [] as CopilotSearch[],
	};
	const emit = (event: CopilotStreamEvent) => {
		if (!run.signal.aborted) appendRunEvent(run.id, event.type, event);
	};

	let chunk = "";
	let chunkTimer: ReturnType<typeof setTimeout> | null = null;
	const flushText = () => {
		if (chunkTimer) clearTimeout(chunkTimer);
		chunkTimer = null;
		if (!chunk) return;
		emit({ type: "text", text: chunk });
		chunk = "";
	};

	let saving = Promise.resolve();
	let saveTimer: ReturnType<typeof setTimeout> | null = null;
	const saveProgress = () => {
		saveTimer = null;
		const patch = {
			text: snapshot.text,
			activities: [...snapshot.activities.values()],
			searches: [...snapshot.searches],
		};
		saving = saving
			.then(() => saveCopilotProgress(actor, sessionId, messageId, patch))
			.catch(() => console.error("未能保存对话进度"));
	};
	const progressed = (delay = PROGRESS_SAVE_MS) => {
		if (delay === 0 && saveTimer) {
			clearTimeout(saveTimer);
			saveTimer = null;
		}
		saveTimer ??= setTimeout(saveProgress, delay);
	};

	let result: CopilotTurnResult | undefined;
	let failure = "";
	try {
		result = await runCopilotTurn(actor, input, {
			signal: run.signal,
			activities: snapshot.activities,
			onEvent(event) {
				if (run.signal.aborted) return;
				if (event.type === "text") {
					snapshot.text += event.text;
					chunk += event.text;
					chunkTimer ??= setTimeout(flushText, TEXT_CHUNK_MS);
				} else {
					flushText();
					if (event.type === "text-reset") snapshot.text = "";
					if (event.type === "search")
						upsertSearch(snapshot.searches, event.search);
					emit(event);
				}
				// 发起的搜索马上挂到这段对话名下，历史里才不会先冒出一条独立的搜索。
				progressed(event.type === "search" ? 0 : undefined);
			},
		});
	} catch (error) {
		if (!run.signal.aborted) failure = failureMessage(error);
	}
	flushText();
	if (saveTimer) clearTimeout(saveTimer);
	await saving;
	const stopped = run.signal.aborted;
	if (stopped) {
		failure = "已停止";
		result = undefined;
	}
	const activities = [...snapshot.activities.values()].map(
		(a): CopilotActivity =>
			a.state === "running" ? { ...a, state: "failed" } : a,
	);
	const searches = snapshot.searches.map(
		(s): CopilotSearch =>
			s.status === "running" ? { ...s, status: "failed" } : s,
	);
	const status = result ? "done" : stopped ? "stopped" : "failed";
	const terminal: CopilotStreamEvent = result
		? {
				type: "result",
				messageId,
				result: { ...result, searches },
				activities,
			}
		: { type: "error", message: failure, messageId };
	try {
		await finishCopilotTurn(
			actor,
			run,
			messageId,
			{
				status,
				text:
					result?.reply ??
					[snapshot.text.trim(), failure].filter(Boolean).join("\n"),
				proposal: result?.proposal ?? null,
				activities,
				searches,
			},
			{ error: status === "failed" ? failure : null, payload: terminal },
		);
	} catch (error) {
		const message = failureMessage(error);
		await finishRun(run.id, {
			status: "failed",
			error: message,
			compact: true,
			payload: {
				type: "error",
				message,
				messageId,
			} satisfies CopilotStreamEvent,
		});
	}
}

/** 运行事件换成页面认的事件；租约过期补出的结束事件没有带内容，按中断说。 */
function streamEvent(event: RunEvent): CopilotStreamEvent | null {
	const payload = event.payload as Partial<CopilotStreamEvent> | null;
	if (payload && typeof payload === "object" && "type" in payload)
		return payload as CopilotStreamEvent;
	return isTerminalEvent(event.type)
		? { type: "error", message: COPILOT_INTERRUPTED }
		: null;
}

function followOf(runId: string): Follow {
	return (afterSeq, onEvent, signal) =>
		followRun(
			runId,
			afterSeq,
			(event) => {
				const wire = streamEvent(event);
				if (wire) onEvent(event.seq, wire);
			},
			signal,
		);
}

/** 订阅本人一段对话最近一次回复的事件；没有回复过或不是本人的对话为 null。 */
export async function followCopilotRun(
	actor: Actor,
	sessionId: string,
): Promise<Follow | null> {
	const run = await latestRun(COPILOT, sessionId);
	return run && run.ownerId === actor.id ? followOf(run.id) : null;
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
