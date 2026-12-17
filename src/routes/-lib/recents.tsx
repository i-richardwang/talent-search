import {
	createContext,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { RecentPage } from "#/capabilities/search/turn-store";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { useWorkspaceContext } from "#/components/workspace-context";
import { recentSearches } from "#/surfaces/rpc/search-functions";
import { mergeHistory, RECENT_PAGE_SIZE } from "./recent";

type Recents = {
	/** null 表示首次加载失败。 */
	page: RecentPage | null;
	moreFailed: boolean;
	reload: () => Promise<void>;
	more: () => Promise<void>;
};

const RecentsContext = createContext<Recents | null>(null);

export function useRecents(): Recents {
	const recents = use(RecentsContext);
	if (!recents) throw new Error("最近搜索要在 RecentsProvider 里读");
	return recents;
}

const FOLLOW_POLL_MS = 3000;

export function RecentsProvider({
	initial,
	children,
}: {
	initial: RecentPage | null;
	children: ReactNode;
}) {
	const [page, setPage] = useState(initial);
	const [moreFailed, setMoreFailed] = useState(false);
	const pending = useRef<AbortController | null>(null);
	const listed = page?.rows.length ?? 0;
	const next = page?.next ?? null;

	const fetchRows = useCallback(
		async (after: string | null, size: number): Promise<RecentPage | null> => {
			pending.current?.abort();
			const request = new AbortController();
			pending.current = request;
			try {
				// 服务端单页有条数上限，重取多页时按游标循环补齐
				let page: RecentPage | null = null;
				const rows: RecentPage["rows"] = [];
				do {
					const fetched: RecentPage = await recentSearches({
						data: { after: page ? page.next : after, size: size - rows.length },
						signal: request.signal,
					});
					if (request.signal.aborted) return null;
					rows.push(...fetched.rows);
					page = { ...fetched, rows };
				} while (page.next !== null && page.rows.length < size);
				return page;
			} catch (error) {
				if (request.signal.aborted) return null;
				throw error;
			} finally {
				if (pending.current === request) pending.current = null;
			}
		},
		[],
	);

	const reload = useCallback(async () => {
		try {
			const fetched = await fetchRows(null, Math.max(listed, RECENT_PAGE_SIZE));
			if (!fetched) return;
			setPage(fetched);
			setMoreFailed(false);
		} catch {
			// 刷新失败时保留已展示数据，待下次重试
		}
	}, [fetchRows, listed]);

	const more = useCallback(async () => {
		if (next === null) return;
		setMoreFailed(false);
		try {
			const fetched = await fetchRows(next, RECENT_PAGE_SIZE);
			if (!fetched) return;
			setPage(
				(current) =>
					current && { ...fetched, rows: [...current.rows, ...fetched.rows] },
			);
		} catch {
			setMoreFailed(true);
		}
	}, [fetchRows, next]);

	const working = page?.rows.some((row) => row.status === "working") ?? false;
	useEffect(() => {
		if (!working) return;
		// 定时轮询让位于用户触发的在途请求，避免中止「加载更多」
		const timer = window.setInterval(() => {
			if (!pending.current) void reload();
		}, FOLLOW_POLL_MS);
		return () => window.clearInterval(timer);
	}, [working, reload]);

	return (
		<RecentsContext value={{ page, moreFailed, reload, more }}>
			{children}
		</RecentsContext>
	);
}

export function StaticRecents({
	page,
	children,
}: {
	page: RecentPage | null;
	children: ReactNode;
}) {
	return (
		<RecentsContext
			value={{
				page,
				moreFailed: false,
				reload: async () => {},
				more: async () => {},
			}}
		>
			{children}
		</RecentsContext>
	);
}

export function useHistory() {
	const recents = useRecents();
	const { copilot } = useViewerPermissions();
	const workspace = useWorkspaceContext();
	const sessions = copilot ? (workspace?.sessions ?? []) : [];
	const { page } = recents;
	const rows = mergeHistory(page?.rows ?? [], sessions);
	const roots = new Set(sessions.flatMap((s) => s.searchRootIds));
	const total = page
		? Math.max(rows.length, page.total - roots.size + sessions.length)
		: rows.length;
	return { ...recents, copilot, page: page ? { ...page, rows, total } : null };
}
