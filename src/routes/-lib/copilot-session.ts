import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "#/components/ui/toast";
import { useWorkspaceContext } from "#/components/workspace-context";
import { localDate } from "#/kernel/format";
import {
	type CopilotBatch,
	type CopilotDraftChange,
	type CopilotPageContext,
	type CopilotReply,
	type CopilotSessionDetail,
	type CopilotSessionSummary,
	type CopilotStoredMessage,
	type CopilotStreamEvent,
	type CopilotTurnInput,
	foldCopilotEvents,
	interruptReply,
	type WorkspaceOp,
} from "#/kernel/workspace-ops";
import {
	editCopilotProposal,
	loadCopilotSession,
	recordCopilotCommit,
} from "#/surfaces/rpc/workspace-functions";
import { useHistory } from "./history";
import { followRunStream } from "./run-stream";

type LiveReply = CopilotReply & { startedAt: number };
type Conversation = {
	summary: CopilotSessionSummary | null;
	messages: CopilotStoredMessage[];
};
const empty: Conversation = { summary: null, messages: [] };

function conversation(detail: CopilotSessionDetail | null): Conversation {
	if (!detail) return empty;
	const { messages, activeRun: _, ...summary } = detail;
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

/** 结束事件换成对话里的一条消息：定稿与服务端存下的就是同一条；中断的还没落库，先按已收到的内容呈现。 */
function endedMessage(
	event: CopilotStreamEvent,
	live: CopilotReply,
	sessionId: string,
	startedAt: number,
): CopilotStoredMessage | null {
	if (event.type === "settled") return event.message;
	if (event.type !== "interrupted") return null;
	return {
		...interruptReply(live),
		id: -startedAt - 1,
		sessionId,
		role: "assistant",
		createdAt: new Date().toISOString(),
	};
}

/**
 * onSearch 只在这一页自己发的话发起了新搜索时调用；后台重连补读到的不算。
 * onSessionCreated 在这一页发的第一句话开出新对话时调用。
 */
export function useCopilotSession(
	context: CopilotPageContext,
	onSearch: (turnId: string) => void,
	onSessionCreated?: (id: string) => void,
) {
	const workspace = useWorkspaceContext();
	const { changed, elsewhere } = useHistory();
	const active = workspace?.activeSessionId ?? null;
	const [version, setVersion] = useState(0);
	const reloadChat = () => setVersion((n) => n + 1);
	// 回复途中页面可能已经换了：事件到达时按当前的页面和开合判断，不按发话那一刻的。
	const latest = useRef({ onSearch, changed, onSessionCreated });
	latest.current = { onSearch, changed, onSessionCreated };
	const [chat, setChat] = useState(empty);
	const [pending, setPending] = useState<LiveReply | null>(null);
	const [saving, setSaving] = useState(false);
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
		let live = foldCopilotEvents([]);
		setPending({ ...live, startedAt });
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
					event.type === "settled" || event.type === "interrupted",
				onConnected: connected,
				onEvent: (event) => {
					if (signal.aborted) return;
					if (event.type === "session") {
						reader.id = event.session.id;
						setChat((prev) => ({
							summary: event.session,
							messages: prev.messages.map((m) =>
								m.id === -startedAt && event.userMessageId
									? {
											...m,
											id: event.userMessageId,
											sessionId: event.session.id,
										}
									: m,
							),
						}));
						if (!inputSessionId) {
							workspace?.selectSession(event.session.id);
							latest.current.onSessionCreated?.(event.session.id);
						}
						connected();
						return;
					}
					const started = live.searches.length;
					const ended = endedMessage(event, live, reader.id ?? "", startedAt);
					const replaced =
						event.type === "settled" ? event.replacedMessageId : undefined;
					live = foldCopilotEvents([event], live);
					if (ended)
						setChat((prev) => ({
							...prev,
							messages: [
								...prev.messages
									.filter((m) => m.id !== ended.id)
									.map((m) =>
										m.id === replaced ||
										(ended.proposal?.originId &&
											m.proposal &&
											(m.proposal.originId ?? m.id) === ended.proposal.originId)
											? { ...m, proposal: null }
											: m,
									),
								ended,
							],
						}));
					else setPending({ ...live, startedAt });
					if (
						event.type === "search" &&
						live.searches.length > started &&
						!reconnect
					)
						latest.current.onSearch(event.search.turnId);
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
		if (detail?.activeRun)
			void follow(detail.id, Date.parse(detail.activeRun.startedAt));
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

	async function edit(
		sessionId: string,
		messageId: number,
		revision: number,
		change: CopilotDraftChange,
	) {
		setSaving(true);
		try {
			const proposal = await editCopilotProposal({
				data: { sessionId, messageId, revision, change },
			});
			setChat((prev) => ({
				...prev,
				messages: prev.messages.map((m) =>
					m.sessionId === sessionId &&
					m.id === messageId &&
					m.proposal &&
					(m.proposal.revision ?? 0) === revision
						? { ...m, proposal }
						: m,
				),
			}));
			void changed(sessionId);
		} finally {
			setSaving(false);
		}
	}

	async function commit(
		sessionId: string,
		messageId: number,
		revision: number,
		operations: WorkspaceOp[],
		digest: string,
		batch: CopilotBatch,
	) {
		setSaving(true);
		let committed = false;
		try {
			const outcome = await recordCopilotCommit({
				data: { batch, digest, messageId, revision, operations, sessionId },
			});
			committed = outcome.status === "committed";
			return outcome;
		} finally {
			setSaving(false);
			if (committed) {
				reloadChat();
				void changed(sessionId);
			}
		}
	}

	function send(text: string, fresh = false) {
		const said = text.trim();
		if (!said || running.current || saving || (!fresh && loading)) return;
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
		saving,
		loading,
		error,
		commit,
		edit,
		send,
		stop,
	};
}
