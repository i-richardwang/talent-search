import type { FollowFilter, IntentFilter } from "#/kernel/candidates";
import type {
	ListSort,
	MemberFilter,
	MemberStage,
} from "#/kernel/sourcing-list";

export type ListSearch = {
	q?: string;
	page?: number;
	type?: "在职员工" | "外部候选人";
	owner?: string;
	stage?: MemberStage;
	intent?: IntentFilter;
	follow?: FollowFilter;
	sort?: ListSort;
	view?: "board";
};

export function listMemberFilters(
	search: ListSearch,
	canReadPool: boolean,
): MemberFilter {
	const external = canReadPool && search.type !== "在职员工";
	return {
		q: search.q ?? "",
		stage: search.stage,
		type: canReadPool ? search.type : undefined,
		sort: canReadPool ? search.sort : undefined,
		owner: external ? search.owner : undefined,
		intent: external ? search.intent : undefined,
		follow: external ? search.follow : undefined,
	};
}
