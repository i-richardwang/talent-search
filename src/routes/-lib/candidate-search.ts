import { type CandidateFilters, candidateFilters } from "#/kernel/candidates";
import { listQueryText, pageParam } from "#/kernel/paging";

export function candidateSearch(search: Record<string, unknown>) {
	const filters: CandidateFilters = {};
	for (const [key, field] of Object.entries(candidateFilters.shape)) {
		const result = field.safeParse(search[key]);
		if (result.success && result.data !== undefined)
			Object.assign(filters, { [key]: result.data });
	}
	return {
		...filters,
		page: pageParam(search.page),
		q: listQueryText(search.q),
		tab: search.tab === "imports" ? ("imports" as const) : undefined,
	};
}

export type CandidateSearch = ReturnType<typeof candidateSearch>;

export function readOnlyCandidateRedirect(search: CandidateSearch) {
	return search.tab === "imports" ||
		search.owner === "mine" ||
		search.pendingOnly
		? candidateSearch({})
		: null;
}
