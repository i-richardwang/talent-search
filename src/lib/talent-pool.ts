import { z } from "zod";
import { TOUCH_INTENTS } from "#/ingestion/touch";

import { EXPORT_MAX } from "#/lib/export";

export const OWNER_PROTECTION_DAYS = 14;

export const intentFilter = z.enum([
	"未触达",
	"已联系未明确",
	...TOUCH_INTENTS,
]);
export const followFilter = z.enum(["due", "week", "unset"]);
export type IntentFilter = z.infer<typeof intentFilter>;
export type FollowFilter = z.infer<typeof followFilter>;

export const poolFilters = z.object({
	all: z.literal(true).optional(),
	owner: z.string().min(1).max(64).optional(),
	pendingOnly: z.literal(true).optional(),
	intent: intentFilter.optional(),
	follow: followFilter.optional(),
	sort: z.enum(["follow", "recent", "name"]).optional(),
});
export type PoolFilters = z.infer<typeof poolFilters>;

const personId = z.string().min(1).max(64);
export const ownerMutation = z.discriminatedUnion("action", [
	z.object({
		action: z.literal("claim"),
		personId,
		confirmTakeover: z.boolean().optional(),
	}),
	z.object({
		action: z.literal("transfer"),
		personId,
		toUserId: z.string().min(1).max(64),
	}),
	z.object({ action: z.literal("release"), personId }),
	z.object({
		action: z.literal("assign"),
		people: z.array(personId).min(1).max(EXPORT_MAX),
		toUserId: personId.nullable(),
	}),
]);
export type OwnerMutation = z.infer<typeof ownerMutation>;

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
