import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "#/components/ui/toast";
import { useWorkspaceContext } from "#/components/workspace-context";
import { localDate } from "#/kernel/format";
import type {
	CopilotActivity,
	CopilotPageContext,
	CopilotSearch,
	CopilotSessionDetail,
	CopilotSessionSummary,
	CopilotStoredMessage,
	WorkspaceOp,
} from "#/kernel/workspace-ops";
import { type CopilotTurnInput, upsertSearch } from "#/kernel/workspace-ops";
import {
	loadCopilotSession,
	recordCopilotCommit,
} from "#/surfaces/rpc/workspace-functions";
import { COPILOT_FAILED, stopCopilot, streamCopilot } from "./copilot-stream";

type LiveReply = {
	text: string;
	activities: CopilotActivity[];
	searches: CopilotSearch[];
	startedAt: number;
};
type Conversation = {
	summary: CopilotSessionSummary | null;
	messages: CopilotStoredMessage[];
};
const empty: Conversation = { summary: null, messages: [] };

function conversation(detail: CopilotSessionDetail | null): Conversation {
	if (!detail) return empty;
	const { messages, ...summary } = detail;
	return { messages, summary };
}

type Reader = {
	id: string | null;
	reconnect: boolean;
	controller: AbortController;
	stopRequested: boolean;
	connected: boolean;
};

export function useCopilotSession(
	context: CopilotPageContext,
	showSearch: (id: string, first: boolean) => void,
	onSessionCreated?: (id: string) => void,
) {
	const workspace = useWorkspaceContext();
	const active = workspace?.activeSessionId ?? null;
	const version = workspace?.sessionsVersion;
	const [chat, setChat] = useState(empty);
	const [pending, setPending] = useState<LiveReply | null>(null);
	const [error, setError] = useState("");
	const [loadFailed, setLoadFailed] = useState(false);
	const running = useRef<Reader | null>(null);
	const loading =
		!pending && !loadFailed && active !== (chat.summary?.id ?? null);
	const stop = () => {
		const reader = running.current;
		if (!reader) return;
		if (!reader.id || !reader.connected) {
			reader.stopRequested = true;
			return;
		}
		void stopCopilot(reader.id).catch(() =>
			toast.error("没能停止回复，请重试"),
		);
	};

	async function follow(input: CopilotTurnInput | string, startedAt: number) {
		const reconnect = typeof input === "string";
		const inputSessionId = reconnect ? input : input.sessionId;
		const reader: Reader = {
			id: inputSessionId ?? null,
			reconnect,
			controller: new AbortController(),
			stopRequested: false,
			connected: false,
		};
		running.current = reader;
		const { signal } = reader.controller;
		let live: LiveReply = { text: "", activities: [], searches: [], startedAt };
		function update(patch: Partial<LiveReply>) {
			live = { ...live, ...patch };
			setPending(live);
		}
		update({});
		const steps = new Map<string, CopilotActivity>();
		const connected = () => {
			if (signal.aborted || !reader.id || reader.connected) return;
			reader.connected = true;
			if (!reconnect) workspace?.invalidateSessions();
			if (reader.stopRequested) stop();
		};
		try {
			await streamCopilot(
				input,
				signal,
				(event) => {
					if (signal.aborted) return;
					switch (event.type) {
						case "session":
							reader.id = event.session.id;
							setChat((prev) => ({ ...prev, summary: event.session }));
							if (!inputSessionId) {
								workspace?.selectSession(event.session.id);
								onSessionCreated?.(event.session.id);
							}
							connected();
							break;
						case "activity": {
							const a = event.activity;
							steps.set(a.id, { ...steps.get(a.id), ...a });
							update({ activities: [...steps.values()] });
							break;
						}
						case "search": {
							const searches = [...live.searches];
							const first = upsertSearch(searches, event.search);
							update({ searches });
							showSearch(
								event.search.turnId,
								first &&
									(!reconnect ||
										(!context.personId && event.search.status === "running")) &&
									context.turnId !== event.search.turnId,
							);
							break;
						}
						case "text":
							update({ text: live.text + event.text });
							break;
						case "text-reset":
							update({ text: "" });
							break;
						case "result":
						case "error":
							setChat((prev) => ({
								...prev,
								messages: [
									...prev.messages.filter((m) => m.status !== "running"),
									{
										role: "assistant",
										status:
											event.type === "result"
												? "done"
												: event.message === "已停止"
													? "stopped"
													: "failed",
										id:
											(event.type === "result" && event.messageId) ||
											-startedAt - 1,
										sessionId: reader.id ?? "",
										text:
											event.type === "result"
												? event.result.reply
												: [live.text, event.message].filter(Boolean).join("\n"),
										activities:
											event.type === "result"
												? (event.activities ?? live.activities)
												: live.activities,
										searches:
											event.type === "result"
												? event.result.searches
												: live.searches,
										proposal:
											event.type === "result" ? event.result.proposal : null,
										createdAt: new Date().toISOString(),
									},
								],
							}));
							break;
					}
				},
				connected,
			);
		} catch (e) {
			if (!signal.aborted)
				setError(e instanceof Error ? e.message : COPILOT_FAILED);
		} finally {
			if (running.current === reader) {
				running.current = null;
				setPending(null);
				if (reader.id && reader.connected)
					workspace?.invalidateSessions(!reconnect);
			}
		}
	}

	const attach = useEffectEvent((detail: CopilotSessionDetail | null) => {
		setChat(conversation(detail));
		if (!detail) workspace?.selectSession(null);
		const last = detail?.messages.at(-1);
		if (last?.status === "running")
			void follow(last.sessionId, Date.parse(last.createdAt));
	});
	useEffect(
		() => () => {
			running.current?.controller.abort();
			running.current = null;
		},
		[],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 同步其他标签页的消息和回执
	useEffect(() => {
		const reader = running.current;
		if (
			reader &&
			(reader.id === active || (reader.id === null && !reader.reconnect))
		)
			return;
		if (reader) {
			reader.controller.abort();
			running.current = null;
			setPending(null);
		}
		setError("");
		setLoadFailed(false);
		if (!active) {
			setChat(empty);
			return;
		}
		const request = new AbortController();
		loadCopilotSession({ data: { sessionId: active }, signal: request.signal })
			.then((detail) => {
				if (!request.signal.aborted && !running.current) {
					setLoadFailed(false);
					attach(detail);
				}
			})
			.catch(() => {
				if (!request.signal.aborted) {
					setLoadFailed(true);
					setError("没能加载对话，请重新选择");
				}
			});
		return () => request.abort();
	}, [active, version]);

	async function commit(
		sessionId: string,
		messageId: number,
		operations: WorkspaceOp[],
	) {
		try {
			return await recordCopilotCommit({
				data: { sessionId, messageId, operations },
			});
		} finally {
			workspace?.invalidateSessions();
		}
	}

	function send(text: string, fresh = false) {
		const said = text.trim();
		if (!said || running.current || (!fresh && loading)) return;
		const base = fresh ? empty : chat;
		const sessionId = base.summary?.id;
		if (fresh) workspace?.selectSession(null);
		setError("");
		setLoadFailed(false);
		const startedAt = Date.now();
		const user: CopilotStoredMessage = {
			role: "user",
			status: "done",
			text: said,
			createdAt: new Date(startedAt).toISOString(),
			id: -startedAt,
			sessionId: sessionId ?? "",
			activities: null,
			proposal: null,
			searches: null,
		};
		setChat({ ...base, messages: [...base.messages, user] });
		return follow(
			{
				sessionId,
				searchRootId: context.turnId,
				messages: [{ role: "user", text: said }],
				context,
				today: localDate(new Date()),
			},
			startedAt,
		);
	}
	return {
		chat: loading ? empty : chat,
		pending,
		busy: Boolean(pending),
		loading,
		error,
		commit,
		send,
		stop,
	};
}
