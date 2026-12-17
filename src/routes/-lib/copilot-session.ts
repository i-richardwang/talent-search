import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "#/components/ui/toast";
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
import {
	deleteCopilotSession,
	loadCopilotSession,
	recordCopilotCommit,
} from "#/surfaces/rpc/workspace-functions";
import { COPILOT_FAILED, streamCopilot } from "./copilot-stream";
import { useStoredId } from "./stored";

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

export function useCopilotSession(
	viewerId: string,
	context: CopilotPageContext,
	showSearch: (turnId: string) => void,
) {
	const key = `copilot:${viewerId}`;
	const [active, select] = useStoredId(key);
	const [chat, setChat] = useState(empty);
	const [pending, setPending] = useState<LiveReply | null>(null);
	const [revision, refresh] = useState(0);
	const [error, setError] = useState("");
	const [loadFailed, setLoadFailed] = useState(false);
	const running = useRef<AbortController | null>(null);
	const channel = useRef<BroadcastChannel | null>(null);
	const busy = Boolean(pending);
	const loading = !busy && !loadFailed && active !== (chat.summary?.id ?? null);
	const invalidate = useCallback(() => refresh((n) => n + 1), []);
	useEffect(() => {
		if (typeof BroadcastChannel === "undefined") return;
		const bus = new BroadcastChannel(key);
		channel.current = bus;
		bus.onmessage = invalidate;
		return () => {
			channel.current = null;
			bus.close();
		};
	}, [key, invalidate]);
	useEffect(() => () => running.current?.abort(), []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 同一会话的消息或回执更新时也要重读
	useEffect(() => {
		if (busy) return;
		if (!active) {
			setLoadFailed(false);
			setChat(empty);
			return;
		}
		const request = new AbortController();
		setLoadFailed(false);
		const load = async () => {
			try {
				const detail = await loadCopilotSession({
					data: { sessionId: active },
					signal: request.signal,
				});
				if (request.signal.aborted || running.current) return;
				setLoadFailed(false);
				setChat(conversation(detail));
				if (!detail) select(null);
			} catch {
				if (!request.signal.aborted) {
					setLoadFailed(true);
					setError("没能加载对话，请重新选择");
				}
			}
		};
		void load();
		return () => request.abort();
	}, [active, select, busy, revision]);

	function switchTo(id: string | null) {
		setError("");
		setLoadFailed(false);
		select(id);
		if (!id) setChat(empty);
		else invalidate();
	}

	async function remove(id: string) {
		try {
			await deleteCopilotSession({ data: { sessionId: id } });
			if (active === id) switchTo(null);
			channel.current?.postMessage(id);
			invalidate();
		} catch {
			toast.error("没能删除对话，请稍后再试");
		}
	}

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
			invalidate();
			channel.current?.postMessage(sessionId);
		}
	}

	async function send(text: string, fresh = false) {
		const said = text.trim();
		if (!said || running.current || (!fresh && loading)) return;
		const controller = new AbortController();
		running.current = controller;
		const base = fresh ? empty : chat;
		let sessionId = base.summary?.id;
		if (fresh) switchTo(null);
		setError("");
		const startedAt = Date.now();
		const user: CopilotStoredMessage = {
			role: "user",
			text: said,
			createdAt: new Date(startedAt).toISOString(),
			id: -startedAt,
			sessionId: sessionId ?? "",
			activities: null,
			proposal: null,
			searches: null,
		};
		setChat({ ...base, messages: [...base.messages, user] });
		let live: LiveReply = { text: "", activities: [], searches: [], startedAt };
		function update(patch: Partial<LiveReply>) {
			live = { ...live, ...patch };
			setPending(live);
		}
		update({});
		const steps = new Map<string, CopilotActivity>();
		let settled = false;
		try {
			await streamCopilot(
				{
					sessionId,
					searchRootId: context.turnId,
					messages: [{ role: "user", text: said }],
					context,
					today: localDate(new Date()),
				},
				controller.signal,
				(event) => {
					switch (event.type) {
						case "session": {
							const session = event.session;
							sessionId = session.id;
							setChat((prev) => ({ ...prev, summary: session }));
							select(session.id);
							channel.current?.postMessage(session.id);
							return;
						}
						case "activity": {
							const a = event.activity;
							steps.set(a.id, { ...steps.get(a.id), ...a });
							update({ activities: [...steps.values()] });
							return;
						}
						case "search":
							update({ searches: [...live.searches, event.search] });
							showSearch(event.search.turnId);
							return;
						case "text":
							update({ text: live.text + event.text });
							return;
						case "text-reset":
							update({ text: "" });
							return;
						case "result": {
							settled = true;
							const reply: CopilotStoredMessage = {
								id: event.messageId ?? -startedAt - 1,
								sessionId: sessionId ?? "",
								role: "assistant",
								createdAt: new Date().toISOString(),
								text: event.result.reply,
								activities: event.activities ?? live.activities,
								proposal: event.result.proposal,
								searches: event.result.searches,
							};
							setChat((prev) => ({
								...prev,
								messages: [...prev.messages, reply],
							}));
							return;
						}
						case "error":
							throw new Error(event.message);
					}
				},
			);
			if (!settled) throw new Error(COPILOT_FAILED);
		} catch (error) {
			if (controller.signal.aborted) {
				setChat((prev) => ({
					...prev,
					messages: [
						...prev.messages,
						{
							id: -startedAt - 1,
							sessionId: sessionId ?? "",
							role: "assistant",
							text: [live.text, "已停止"].filter(Boolean).join("\n"),
							activities: live.activities,
							searches: live.searches,
							proposal: null,
							createdAt: new Date().toISOString(),
						},
					],
				}));
			} else setError(error instanceof Error ? error.message : COPILOT_FAILED);
		} finally {
			running.current = null;
			setPending(null);
			if (sessionId) channel.current?.postMessage(sessionId);
		}
	}
	return {
		chat: loading ? empty : chat,
		pending,
		busy,
		loading,
		revision,
		error,
		switchTo,
		remove,
		commit,
		send,
		stop: () => running.current?.abort(),
	};
}
