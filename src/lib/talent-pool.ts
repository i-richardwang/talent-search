import { z } from "zod";
import { TOUCH_INTENTS } from "#/ingestion/touch";
import { EXPORT_MAX } from "#/lib/export";
export const intentFilter = z.enum([
	"未触达",
	"已联系未明确",
	...TOUCH_INTENTS,
]);
export const followFilter = z.enum(["due", "week", "unset"]);
export type IntentFilter = z.infer<typeof intentFilter>;
export type FollowFilter = z.infer<typeof followFilter>;

export const poolFilters = z.object({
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

/**
 * 当前账号对一个人的跟进人能做什么，详情和名单的一格共用，服务端 `changePersonOwner` 是最后一道。
 * `claim` 是把跟进人换成自己：没人跟进时认领，别人在跟进时接手，别人在保护期内（管理员除外）要确认。
 * 当前跟进人和管理员可以转交、放弃。只有外部候选人有跟进人，只有能维护人才池的账号能动它。
 */
export function ownerActions(
	person: {
		external: boolean;
		ownerId: string | null;
		ownerProtected: boolean;
	},
	viewer: { id: string | null; admin: boolean; operate: boolean },
) {
	const canOperate = person.external && viewer.operate;
	const isOwner = viewer.id !== null && viewer.id === person.ownerId;
	return {
		claim:
			!canOperate || isOwner
				? null
				: person.ownerProtected && !viewer.admin
					? ("confirm" as const)
					: ("direct" as const),
		canTransfer: canOperate && (isOwner || viewer.admin),
		canRelease:
			canOperate && person.ownerId !== null && (isOwner || viewer.admin),
	};
}

/** 登记联系时接管他人负责的候选人：保护期外直接接管，保护期内须确认已与原跟进人沟通。 */
export const touchTakeover = z.enum(["direct", "confirm"]);
export type TouchTakeover = z.infer<typeof touchTakeover>;

export const DEFAULT_POOL_ID = "external";
