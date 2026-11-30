import { listQueryText, pageParam } from "#/lib/paging";

export function poolSearch(search: Record<string, unknown>) {
	return {
		page: pageParam(search.page),
		poolId: typeof search.poolId === "string" ? search.poolId : undefined,
		q: listQueryText(search.q),
		tab: search.tab === "imports" ? ("imports" as const) : undefined,
	};
}
