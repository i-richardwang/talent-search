import "@tanstack/react-start/server-only";
import { failureMessage } from "#/capabilities/errors";
import {
	CopilotConflict,
	finishCopilotAssistantTurn,
	startCopilotAssistantTurn,
	updateCopilotAssistantProgress,
} from "#/capabilities/workspace/sessions";
import {
	type CopilotActivity,
	type CopilotSearch,
	type CopilotSessionSummary,
	type CopilotStreamEvent,
	type CopilotTurnInput,
	type CopilotTurnResult,
	upsertSearch,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";
import { runCopilotTurn } from "./copilot";

type Listener = (event: CopilotStreamEvent) => void;
type Run = {
	sessionId: string;
	ownerId: string;
	messageId: number;
	startedAt: number;
	controller: AbortController;
	listeners: Set<Listener>;
	done: Promise<void>;
	snapshot: {
		text: string;
		activities: Map<string, CopilotActivity>;
		searches: CopilotSearch[];
	};
};
const runs = new Map<string, Run>();
// 从占用会话到事务提交后的注册之间，其他请求不能把占位消息误判为遗留任务。
const starting = new Map<string, Promise<void>>();
export const isCopilotRunActive = (id: string) =>
	runs.has(id) || starting.has(id);

export async function startCopilotRun(
	actor: Actor,
	session: CopilotSessionSummary,
	input: CopilotTurnInput,
	userText: string,
) {
	const id = session.id;
	if (isCopilotRunActive(id)) throw new CopilotConflict();
	const ready = Promise.withResolvers<void>();
	starting.set(id, ready.promise);
	try {
		const { assistantMessageId } = await startCopilotAssistantTurn(actor, id, {
			userText,
			searchRootId: input.searchRootId,
		});
		launchCopilotRun(actor, session, assistantMessageId, input);
	} finally {
		starting.delete(id);
		ready.resolve();
	}
}

export function launchCopilotRun(
	actor: Actor,
	session: CopilotSessionSummary,
	messageId: number,
	input: CopilotTurnInput,
) {
	if (runs.has(session.id)) throw new CopilotConflict();
	const run: Run = {
		sessionId: session.id,
		ownerId: actor.id,
		messageId,
		startedAt: Date.now(),
		controller: new AbortController(),
		snapshot: { text: "", activities: new Map(), searches: [] },
		listeners: new Set(),
		done: Promise.resolve(),
	};
	runs.set(session.id, run);
	run.done = execute(actor, run, input).finally(() => runs.delete(session.id));
	return run;
}

async function execute(actor: Actor, run: Run, input: CopilotTurnInput) {
	const { sessionId, messageId, snapshot, controller, listeners } = run;
	const broadcast = (event: CopilotStreamEvent) => {
		for (const listener of listeners) {
			try {
				listener(event);
			} catch {
				listeners.delete(listener);
			}
		}
	};
	let queue = Promise.resolve();
	let result: CopilotTurnResult | undefined;
	let failure = "";
	try {
		result = await runCopilotTurn(actor, input, {
			signal: controller.signal,
			activities: snapshot.activities,
			onEvent(event) {
				if (controller.signal.aborted) return;
				if (event.type === "search")
					upsertSearch(snapshot.searches, event.search);
				if (event.type === "text") snapshot.text += event.text;
				if (event.type === "text-reset") snapshot.text = "";
				if (event.type === "activity" || event.type === "search") {
					const patch = {
						text: snapshot.text,
						activities: [...snapshot.activities.values()],
						searches: [...snapshot.searches],
					};
					queue = queue
						.then(() =>
							updateCopilotAssistantProgress(
								actor,
								sessionId,
								messageId,
								patch,
							),
						)
						.catch(() => {
							console.error("未能保存对话进度");
						});
				}
				broadcast(event);
			},
		});
	} catch (error) {
		if (!controller.signal.aborted) failure = failureMessage(error);
	}
	await queue;
	if (controller.signal.aborted) {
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
	try {
		await finishCopilotAssistantTurn(actor, sessionId, messageId, {
			status: result
				? "done"
				: controller.signal.aborted
					? "stopped"
					: "failed",
			text:
				result?.reply ??
				[snapshot.text.trim(), failure].filter(Boolean).join("\n"),
			proposal: result?.proposal ?? null,
			activities,
			searches,
		});
		broadcast(
			result
				? {
						type: "result",
						messageId,
						result: { ...result, searches },
						activities,
					}
				: { type: "error", message: failure },
		);
	} catch (error) {
		broadcast({ type: "error", message: failureMessage(error) });
	}
}

export function subscribeCopilotRun(
	actor: Actor,
	sessionId: string,
	listener: Listener,
) {
	const run = runs.get(sessionId);
	if (!run || actor.id !== run.ownerId) return null;
	const { activities, searches, text } = run.snapshot;
	for (const activity of activities.values())
		listener({ type: "activity", activity });
	for (const search of searches) listener({ type: "search", search });
	if (text) listener({ type: "text", text });
	run.listeners.add(listener);
	return () => run.listeners.delete(listener);
}

export async function stopCopilotRun(actor: Actor, sessionId: string) {
	await starting.get(sessionId);
	const run = runs.get(sessionId);
	if (!run || actor.id !== run.ownerId) return false;
	run.controller.abort();
	await run.done;
	return true;
}
