import { useCallback, useEffect, useRef, useState } from "react";
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";
import { listCopilotSessions } from "#/surfaces/rpc/workspace-functions";
import { useRecents } from "./recents";
import { useStoredId } from "./stored";

export function useSessionIndex(viewer: string | null) {
	const key = `copilot:${viewer}`;
	const [activeSessionId, selectSession] = useStoredId(key);
	const [index, setIndex] = useState<{
		viewer: string;
		rows: CopilotSessionSummary[];
	} | null>(null);
	const sessions = index && index.viewer === viewer ? index.rows : [];
	const [sessionsVersion, refresh] = useState(0);
	const channel = useRef<BroadcastChannel | null>(null);
	const { page } = useRecents();
	const invalidateSessions = useCallback((broadcast = true) => {
		refresh((n) => n + 1);
		if (broadcast) channel.current?.postMessage("refresh");
	}, []);
	useEffect(() => {
		if (!viewer || typeof BroadcastChannel === "undefined") return;
		const bus = new BroadcastChannel(key);
		channel.current = bus;
		bus.onmessage = () => invalidateSessions(false);
		return () => {
			bus.close();
			channel.current = null;
		};
	}, [viewer, key, invalidateSessions]);
	const working = sessions.some((s) => s.running);
	useEffect(() => {
		if (!working) return;
		const timer = setInterval(() => invalidateSessions(false), 3000);
		return () => clearInterval(timer);
	}, [working, invalidateSessions]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 直接编辑搜索条件后也要同步对话的末轮
	useEffect(() => {
		if (!viewer) return;
		const request = new AbortController();
		listCopilotSessions({ signal: request.signal })
			.then((rows) => {
				if (!request.signal.aborted) setIndex({ viewer, rows });
			})
			.catch(() => {});
		return () => request.abort();
	}, [viewer, sessionsVersion, page]);
	return {
		activeSessionId,
		selectSession,
		sessions,
		sessionsVersion,
		invalidateSessions,
	};
}
