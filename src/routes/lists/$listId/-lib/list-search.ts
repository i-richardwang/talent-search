import type { ListSort, MemberStage } from "#/lib/sourcing-list";
import type { FollowFilter, IntentFilter } from "#/lib/talent-pool";

/** 一份清单页的地址：名单的筛选、排序、页码和看的是表格还是看板。 */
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
