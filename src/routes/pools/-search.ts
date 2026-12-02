import { listQueryText, pageParam } from "#/lib/paging";
import { type PoolFilters, poolFilters } from "#/lib/talent-pool";

export function poolSearch(search: Record<string, unknown>) {
	const filters: PoolFilters = {};
	for (const [key, field] of Object.entries(poolFilters.shape)) {
		const result = field.safeParse(search[key]);
		if (result.success && result.data !== undefined)
			Object.assign(filters, { [key]: result.data });
	}
	return {
		...filters,
		page: pageParam(search.page),
		poolId: typeof search.poolId === "string" ? search.poolId : undefined,
		q: listQueryText(search.q),
		tab: search.tab === "imports" ? ("imports" as const) : undefined,
	};
}

export function readOnlyPoolRedirect(search: ReturnType<typeof poolSearch>) {
	return search.tab === "imports" ||
		search.owner === "mine" ||
		search.pendingOnly
		? poolSearch({ poolId: search.poolId, all: search.all })
		: null;
}
