import { ALL_MODULES, type ModuleSet } from "#/kernel/modules";
import {
	FILTER_KEYS,
	type RosterView,
	type SearchFilters,
	sanitizeFilters,
} from "#/kernel/search/params";
import { RESULT_MAX, RESULT_PAGE } from "#/kernel/search/weights";

export type View = SearchFilters & {
	n?: number;
	/** 看的是核验后不符的人，而不是名单。 */
	excluded?: true;
};

/** 路由 validateSearch 阶段尚无装配上下文，按全量维度解析；进入页面后再按激活模块收敛。 */
export function validateView(s: Record<string, unknown>): View {
	return {
		...sanitizeFilters(s, ALL_MODULES),
		n: pageSize(s.n),
		...(s.excluded === true && { excluded: true }),
	};
}

export function activeView(view: View, modules: ModuleSet): View {
	return {
		...sanitizeFilters(view, modules),
		n: view.n,
		...(view.excluded && { excluded: true }),
	};
}

function pageSize(v: unknown) {
	const n = Number(v);
	if (!Number.isInteger(n) || n % RESULT_PAGE !== 0) return undefined;
	const capped = Math.min(n, RESULT_MAX);
	return capped > RESULT_PAGE ? capped : undefined;
}

export function pageLimit(v: View) {
	return v.n ?? RESULT_PAGE;
}

export function rosterView(v: View): RosterView {
	return v.excluded ? "excluded" : "roster";
}

export function reachOf(total: number) {
	return Math.min(total, RESULT_MAX);
}

export function canLoadMore(v: View, total: number) {
	return pageLimit(v) < reachOf(total);
}

export function morePage(v: View): Partial<View> {
	return { n: Math.min(pageLimit(v) + RESULT_PAGE, RESULT_MAX) };
}

export function changesFilters(next: Partial<View>) {
	return FILTER_KEYS.some((key) => key in next);
}

export function onlyMore(next: View, prev: View | undefined) {
	if (!prev) return false;
	if (pageLimit(next) <= pageLimit(prev)) return false;
	return sameList(next, prev);
}

export function viewChanged(next: View, prev: View | undefined) {
	if (!prev) return true;
	if (pageLimit(next) !== pageLimit(prev)) return true;
	return !sameList(next, prev);
}

/** 筛选与看的是哪一份名单都没变，只可能差在加载了多少。 */
function sameList(next: View, prev: View) {
	return (
		next.excluded === prev.excluded &&
		FILTER_KEYS.every((key) => same(next[key], prev[key]))
	);
}

function same(a: View[keyof View], b: View[keyof View]) {
	if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
	return JSON.stringify(a) === JSON.stringify(b);
}

export function toFilters(v: View): SearchFilters {
	const { n: _page, excluded: _list, ...filters } = v;
	return filters;
}

export const CLEARED_FILTERS = Object.fromEntries(
	FILTER_KEYS.map((key) => [key, undefined]),
) as { [K in (typeof FILTER_KEYS)[number]]: undefined };
