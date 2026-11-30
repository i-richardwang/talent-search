export const DEFAULT_POOL_ID = "external";

export function selectTalentPool<T extends { id: string }>(
	pools: readonly T[],
	requested?: string,
): T | undefined {
	return (
		pools.find((pool) => pool.id === requested) ??
		pools.find((pool) => pool.id === DEFAULT_POOL_ID) ??
		pools[0]
	);
}
