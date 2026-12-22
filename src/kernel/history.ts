import type { RecentSearch } from "./search/turn";

/** 一段 AI 助手对话在历史里的样子；对话里发起的搜索归在它名下，不另占一行。 */
export type RecentSession = {
	sessionId: string;
	title: string;
	running: boolean;
	latestTurnId: string | null;
	/** 距最近一次回复的秒数，在数据库侧计算以保证 SSR 与水合一致 */
	ageSeconds: number;
	at: string;
};

export type HistoryItem =
	| ({ kind: "search" } & RecentSearch)
	| ({ kind: "session" } & RecentSession);

/** 对话与独立搜索排在同一条时间线上；next 是这条时间线上的游标。 */
export type HistoryPage = {
	rows: HistoryItem[];
	total: number;
	next: string | null;
};

export const historyKey = (item: HistoryItem) =>
	item.kind === "session"
		? `session:${item.sessionId}`
		: `search:${item.turnId}`;

export const historyWorking = (item: HistoryItem) =>
	item.kind === "session" ? item.running : item.status === "working";
