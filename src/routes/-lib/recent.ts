import { activeConditions } from "#/capabilities/search/compile";
import { keywordsOf, keywordTitle } from "#/capabilities/search/keywords";
import type { RecentSearch } from "#/capabilities/search/turn-store";
import { labelsInSentence } from "#/kernel/search/query";
import type { CopilotSessionSummary } from "#/kernel/workspace-ops";

export const NAV_RECENT_COUNT = 10;
export const HOME_RECENT_COUNT = 8;

export const RECENT_PAGE_SIZE = Math.max(NAV_RECENT_COUNT, HOME_RECENT_COUNT);

export function recentLabel(record: Pick<RecentSearch, "spec" | "title">) {
	if (record.title) return record.title;
	const keywords =
		record.spec && "conditions" in record.spec
			? keywordsOf(record.spec.conditions)
			: null;
	if (keywords) return keywordTitle(keywords);
	return active(record) || "无搜索条件";
}

const RECENT_STATUS_TEXT = {
	working: "正在搜索…",
	failed: "没有完成，打开可以重试",
} as const;

export function recentSummary(
	record: Pick<RecentSearch, "spec" | "status" | "title">,
): string | undefined {
	if (record.status) return RECENT_STATUS_TEXT[record.status];
	if (!record.title) return undefined;
	return active(record) || undefined;
}

function active(record: Pick<RecentSearch, "spec">) {
	if (!record.spec) return "";
	return labelsInSentence(activeConditions(record.spec));
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 使用服务端计算的 ageSeconds 以避免 SSR 水合时钟偏差；at 格式为 YYYY-MM-DD HH:MM。 */
export function ago(record: { ageSeconds: number; at: string }): string {
	const s = record.ageSeconds;
	if (s < MINUTE) return "刚刚";
	if (s < HOUR) return `${Math.floor(s / MINUTE)} 分钟前`;
	if (s < DAY) return `${Math.floor(s / HOUR)} 小时前`;
	if (s < 2 * DAY) return "昨天";
	if (s < 7 * DAY) return `${Math.floor(s / DAY)} 天前`;
	const [year, month, day] = record.at.slice(0, 10).split("-").map(Number);
	return s < 365 * DAY ? `${month}月${day}日` : `${year}年${month}月`;
}

export type HistoryItem = RecentSearch | CopilotSessionSummary;
export const historyKey = (item: HistoryItem) =>
	"id" in item ? `session:${item.id}` : item.turnId;
export function standalone<T extends { rootTurnId?: string; turnId: string }>(
	rows: T[],
	sessions: CopilotSessionSummary[],
) {
	const linked = new Set(sessions.flatMap((s) => s.searchRootIds));
	return rows.filter((row) => !linked.has(row.rootTurnId ?? row.turnId));
}
export function mergeHistory(
	rows: RecentSearch[],
	sessions: CopilotSessionSummary[],
): HistoryItem[] {
	if (!sessions.length) return rows;
	const time = (item: HistoryItem) =>
		Date.parse("id" in item ? item.updatedAt : (item.createdAt ?? item.at));
	return [...sessions, ...standalone(rows, sessions)].sort(
		(a, b) => time(b) - time(a),
	);
}
