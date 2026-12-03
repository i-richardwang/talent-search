import { type FollowUpFilters, followUpFilters } from "#/lib/follow-ups";
import { listQueryText, pageParam } from "#/lib/paging";

export type FollowUpSearch = FollowUpFilters & { q?: string; page?: number };

/** 地址上只留合法取值；跟进日期只属于「我负责的」，默认视图上丢掉。 */
export function followUpSearch(
	search: Record<string, unknown>,
): FollowUpSearch {
	const result: FollowUpSearch = {};
	for (const [key, field] of Object.entries(followUpFilters.shape)) {
		const parsed = field.safeParse(search[key]);
		if (parsed.success && parsed.data !== undefined)
			Object.assign(result, { [key]: parsed.data });
	}
	if (result.view !== "owned") {
		delete result.view;
		delete result.follow;
	}
	const q = listQueryText(search.q);
	if (q) result.q = q;
	const page = pageParam(search.page);
	if (page) result.page = page;
	return result;
}
