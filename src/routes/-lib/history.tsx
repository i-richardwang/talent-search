import {
	createContext,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";
import { useViewerPermissions } from "#/components/viewer-permissions";
import { type HistoryPage, historyWorking } from "#/kernel/history";
import { recentHistory } from "#/surfaces/rpc/search-functions";
import { poll } from "./poll";
import { RECENT_PAGE_SIZE } from "./recent";

type History = {
	/** null 表示首次加载失败。 */
	page: HistoryPage | null;
	moreFailed: boolean;
	reload: () => Promise<void>;
	more: () => Promise<void>;
	/** 这一页改动了历史：重读，并让同一账号的其他标签页跟着重读；sessionId 是有新内容的对话。 */
	changed: (sessionId?: string) => Promise<void>;
	/** 其他标签页里刚有新内容的对话；每次通知都是新对象。 */
	elsewhere: { sessionId: string } | null;
};

const HistoryContext = createContext<History | null>(null);

export function useHistory(): History {
	const history = use(HistoryContext);
	if (!history) throw new Error("最近记录要在 HistoryProvider 里读");
	return history;
}

const FOLLOW_POLL_MS = 3000;

/** 对话与搜索的历史只在这里取一份；有在跑的记录时定时重读，标签页切到后台就停。 */
export function HistoryProvider({
	initial,
	children,
}: {
	initial: HistoryPage | null;
	children: ReactNode;
}) {
	const { viewerId } = useViewerPermissions();
	const [page, setPage] = useState(initial);
	const [moreFailed, setMoreFailed] = useState(false);
	const [elsewhere, setElsewhere] = useState<History["elsewhere"]>(null);
	const pending = useRef<AbortController | null>(null);
	const channel = useRef<BroadcastChannel | null>(null);
	const listed = page?.rows.length ?? 0;
	const next = page?.next ?? null;

	const fetchRows = useCallback(
		async (after: string | null, size: number): Promise<HistoryPage | null> => {
			pending.current?.abort();
			const request = new AbortController();
			pending.current = request;
			try {
				// 服务端单页有条数上限，重取多页时按游标循环补齐
				let page: HistoryPage | null = null;
				const rows: HistoryPage["rows"] = [];
				do {
					const fetched: HistoryPage = await recentHistory({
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

	const changed = useCallback(
		(sessionId?: string) => {
			channel.current?.postMessage(sessionId ?? null);
			return reload();
		},
		[reload],
	);

	const onElsewhere = useEffectEvent((sessionId: string | null) => {
		if (sessionId) setElsewhere({ sessionId });
		void reload();
	});
	useEffect(() => {
		if (!viewerId || typeof BroadcastChannel === "undefined") return;
		const bus = new BroadcastChannel(`history:${viewerId}`);
		channel.current = bus;
		bus.onmessage = (event: MessageEvent<string | null>) =>
			onElsewhere(event.data);
		return () => {
			bus.close();
			channel.current = null;
		};
	}, [viewerId]);

	// 根路由重新取数后跟着换；已经翻过页的按现有条数重读，不缩回第一页。
	const adopted = useRef(initial);
	const adopt = useEffectEvent((fresh: HistoryPage) => {
		if (listed > RECENT_PAGE_SIZE) void reload();
		else setPage(fresh);
	});
	useEffect(() => {
		if (!initial || adopted.current === initial) return;
		adopted.current = initial;
		adopt(initial);
	}, [initial]);

	const working = page?.rows.some(historyWorking) ?? false;
	useEffect(() => {
		if (!working) return;
		return poll(FOLLOW_POLL_MS, async () => {
			// 让位于用户触发的在途请求，避免中止「加载更多」
			if (!pending.current) await reload();
			return true;
		});
	}, [working, reload]);

	return (
		<HistoryContext
			value={{ page, moreFailed, reload, more, changed, elsewhere }}
		>
			{children}
		</HistoryContext>
	);
}

const settled = async () => {};

export function StaticHistory({
	page,
	children,
}: {
	page: HistoryPage | null;
	children: ReactNode;
}) {
	return (
		<HistoryContext
			value={{
				page,
				moreFailed: false,
				reload: settled,
				more: settled,
				changed: settled,
				elsewhere: null,
			}}
		>
			{children}
		</HistoryContext>
	);
}
