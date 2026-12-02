import { z } from "zod";
import { TOUCH_INTENTS } from "#/ingestion/touch";
import { EXPORT_MAX } from "#/lib/export";
import { localDate } from "#/lib/format";

export const OWNER_PROTECTION_DAYS = 14;

/** 判断外部候选人的当前跟进归属是否仍在活跃防撞单保护期内。 */
export function isOwnerProtected(
	owner: {
		ownerId: string | null;
		ownerActive: boolean;
		ownerAssignedAt: Date | string | null;
		lastTouchedAt: string | null;
		nextFollowUpAt: string | null;
	},
	today: string,
): boolean {
	if (!owner.ownerId || !owner.ownerActive) return false;
	if (owner.nextFollowUpAt && owner.nextFollowUpAt >= today) return true;
	const cutoff = Date.parse(today) - OWNER_PROTECTION_DAYS * 86_400_000;
	const assignedDay =
		owner.ownerAssignedAt instanceof Date
			? localDate(owner.ownerAssignedAt)
			: (owner.ownerAssignedAt?.slice(0, 10) ?? null);
	return [assignedDay, owner.lastTouchedAt].some(
		(day) => day !== null && Date.parse(day) >= cutoff,
	);
}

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
