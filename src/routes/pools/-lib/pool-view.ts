import { DEFAULT_POOL_ID } from "#/lib/talent-pool";
import type { poolSearch } from "#/routes/-lib/pool-search";
import type { PoolSummary } from "#/server/talent-pools";

type PoolTarget = ReturnType<typeof poolSearch>;

/** 导航加载期间优先采用目标路由参数 target，避免页头、侧栏与筛选状态滞后。 */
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

export function defaultUploadPool(pools: readonly PoolSummary[]) {
	return pools.find((pool) => pool.id === DEFAULT_POOL_ID) ?? pools[0];
}
