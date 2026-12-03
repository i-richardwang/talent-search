import { DEFAULT_POOL_ID } from "#/lib/talent-pool";
import type { poolSearch } from "#/routes/-lib/pool-search";
import type { PoolSummary } from "#/server/talent-pools";

type PoolTarget = ReturnType<typeof poolSearch>;

/**
 * 这一页正在看什么：哪个池、哪一页签、第几页、搜的词和筛选。导航还在取数时读目标地址
 * （`target`），页头、左栏和筛选先换过去；没有目标地址时读已载入的这一份。
 */
export function poolView(
	board: {
		pools: readonly PoolSummary[];
		selected: string | null;
		q: string;
		list: { tab: "members" | "imports"; table: { page: number } };
	},
	target?: PoolTarget,
) {
	const tab = target ? (target.tab ?? "members") : board.list.tab;
	// 没有池或池不在可见的池里，就是全部候选人；导入与确认跨池，不分池
	const selected =
		tab === "imports" ? null : target ? target.poolId : board.selected;
	const pool = board.pools.find((p) => p.id === selected);
	return {
		follow: target?.follow,
		intent: target?.intent,
		owner: target?.owner,
		page: target ? (target.page ?? 1) : board.list.table.page,
		pendingOnly: target?.pendingOnly,
		pool,
		q: target?.q ?? board.q,
		sort: target?.sort,
		tab,
	};
}

export type PoolView = ReturnType<typeof poolView>;

/** 看全部候选人时上传简历落到的池：默认池，看不到默认池时是第一个可见的池。 */
export function defaultUploadPool(pools: readonly PoolSummary[]) {
	return pools.find((pool) => pool.id === DEFAULT_POOL_ID) ?? pools[0];
}
