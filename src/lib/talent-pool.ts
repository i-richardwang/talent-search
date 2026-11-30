import { z } from "zod";
import { TOUCH_INTENTS } from "#/ingestion/touch";
export const poolFilters = z.object({
	all: z.literal(true).optional(),
	mine: z.literal(true).optional(),
	pendingOnly: z.literal(true).optional(),
	intent: z.enum(["未触达", "已联系未明确", ...TOUCH_INTENTS]).optional(),
	follow: z.enum(["due", "week", "unset"]).optional(),
	sort: z.enum(["follow", "recent", "name"]).optional(),
});
export type PoolFilters = z.infer<typeof poolFilters>;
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
