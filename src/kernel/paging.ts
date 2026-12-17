export const PAGE_SIZE = 50;
export const PEOPLE_BATCH_MAX = 5000;
const LIST_QUERY_MAX = 64;

export const RUNS_PAGE = 6;

export type TablePage<T> = {
	total: number;
	pages: number;
	/** 当前页首行在总结果中的 1-based 序号；无数据时为 0。 */
	from: number;
	page: number;
	rows: T[];
};

type PageSlice = {
	page: number;
	pages: number;
	offset: number;
	limit: number;
};

export function pageParam(value: unknown): number | undefined {
	const n = Math.trunc(Number(value));
	return Number.isFinite(n) && n > 1 ? n : undefined;
}

export function listQueryText(value: unknown): string {
	return typeof value === "string" ? value.trim().slice(0, LIST_QUERY_MAX) : "";
}

export function tableQuery(d: { q: unknown; page: unknown }): {
	q: string;
	page: number;
} {
	return {
		q: listQueryText(d.q),
		page: Number(d.page) || 1,
	};
}

export function pageAt(
	total: number,
	want: unknown,
	size: number = PAGE_SIZE,
): PageSlice {
	const pages = Math.max(1, Math.ceil(total / size));
	const page = Math.min(pageParam(want) ?? 1, pages);
	return { limit: size, offset: (page - 1) * size, page, pages };
}

export function tablePage<T>(
	rows: T[],
	total: number,
	at: PageSlice,
): TablePage<T> {
	return {
		from: rows.length === 0 ? 0 : at.offset + 1,
		page: at.page,
		pages: at.pages,
		rows,
		total,
	};
}
