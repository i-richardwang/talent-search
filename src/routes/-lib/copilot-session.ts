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
	CopilotStreamEvent,
	WorkspaceOp,
} from "#/kernel/workspace-ops";
import { type CopilotTurnInput, upsertSearch } from "#/kernel/workspace-ops";
import {
	loadCopilotSession,
	recordCopilotCommit,
} from "#/surfaces/rpc/workspace-functions";
import { useHistory } from "./history";
import { followRunStream } from "./run-stream";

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

const COPILOT_FAILED = "AI 助手暂时没有回应，请稍后再试";

const streamUrl = (sessionId: string, afterSeq = 0) =>
	`/api/copilot?sessionId=${encodeURIComponent(sessionId)}&afterSeq=${afterSeq}`;

async function stopReply(sessionId: string) {
	const response = await fetch(streamUrl(sessionId), { method: "DELETE" });
	if (!response.ok) throw new Error("没能停止回复，请重试");
}

const postTurn = (input: CopilotTurnInput) => (signal: AbortSignal) =>
	fetch("/api/copilot", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(input),
		signal,
	});

type Settled = Extract<CopilotStreamEvent, { type: "result" | "error" }>;

/** 结束事件就是定稿，与服务端存下的一致，不必再取一遍对话。 */
function settledReply(
	event: Settled,
	live: LiveReply,
	sessionId: string,
): CopilotStoredMessage {
	const base = {
		role: "assistant" as const,
		id: event.messageId || -live.startedAt - 1,
		sessionId,
		createdAt: new Date().toISOString(),
	};
	if (event.type === "result")
		return {
			...base,
			status: "done",
			text: event.result.reply,
			activities: event.activities ?? live.activities,
			searches: event.result.searches,
			proposal: event.result.proposal,
		};
	return {
		...base,
		status: event.message === "已停止" ? "stopped" : "failed",
		text: [live.text.trim(), event.message].filter(Boolean).join("\n"),
		activities: live.activities.map((a) =>
			a.state === "running" ? { ...a, state: "failed" } : a,
		),
		searches: live.searches.map((s) =>
			s.status === "running" ? { ...s, status: "failed" } : s,
		),
		proposal: null,
	};
}

/** onSearch 只在这一页自己发的话发起了新搜索时调用；后台重连补读到的不算。 */
export function useCopilotSession(
	context: CopilotPageContext,
	onSearch: (turnId: string) => void,
) {
	const workspace = useWorkspaceContext();
	const { changed, elsewhere } = useHistory();
	const active = workspace?.activeSessionId ?? null;
	const [version, setVersion] = useState(0);
	const reloadChat = () => setVersion((n) => n + 1);
	// 回复途中页面可能已经换了：事件到达时按当前的页面和开合判断，不按发话那一刻的。
	const latest = useRef({ onSearch, changed });
	latest.current = { onSearch, changed };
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
		void stopReply(reader.id).catch(() => toast.error("没能停止回复，请重试"));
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
			if (!reconnect) void latest.current.changed(reader.id);
			if (reader.stopRequested) stop();
		};
		try {
			await followRunStream<CopilotStreamEvent>({
				// 发出去的话还没被接下时不能订阅：读到的会是这段对话的上一次回复。
				url: (afterSeq) =>
					reader.id && (reconnect || reader.connected)
						? streamUrl(reader.id, afterSeq)
						: null,
				open: typeof input === "string" ? undefined : postTurn(input),
				signal,
				failed: COPILOT_FAILED,
				isTerminal: (event) =>
					event.type === "result" || event.type === "error",
				onConnected: connected,
				onEvent: (event) => {
					if (signal.aborted) return;
					switch (event.type) {
						case "session":
							reader.id = event.session.id;
							setChat((prev) => ({ ...prev, summary: event.session }));
							if (!inputSessionId) workspace?.selectSession(event.session.id);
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
							if (first && !reconnect)
								latest.current.onSearch(event.search.turnId);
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
									settledReply(event, live, reader.id ?? ""),
								],
							}));
							break;
					}
				},
			});
		} catch (e) {
			if (signal.aborted) return;
			// 没等到结束事件：这次回复到底怎样以服务端存下的为准。
			if (reader.connected) reloadChat();
			else setError(e instanceof Error ? e.message : COPILOT_FAILED);
		} finally {
			if (running.current === reader) {
				running.current = null;
				setPending(null);
				// 结束事件已经带来定稿，正看着这段对话的标签页都不用再取一遍。
				if (reader.connected) void latest.current.changed();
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
	const synced = useEffectEvent((sessionId: string) => {
		if (sessionId === active) reloadChat();
	});
	useEffect(() => {
		if (elsewhere) synced(elsewhere.sessionId);
	}, [elsewhere]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: version 变了表示这段对话在别处有了新内容或回执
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
		digest: string,
	) {
		let halted = false;
		try {
			const outcome = await recordCopilotCommit({
				data: { digest, messageId, operations, sessionId },
			});
			halted = outcome.status !== "committed";
			return outcome;
		} finally {
			if (!halted) {
				reloadChat();
				void changed(sessionId);
			}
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
