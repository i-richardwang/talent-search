import { z } from "zod";
import { TOUCH_INTENTS } from "#/ingestion/touch";
import { PEOPLE_BATCH_MAX } from "#/lib/paging";
export const intentFilter = z.enum([
	"未触达",
	"已联系未明确",
	...TOUCH_INTENTS,
]);
export const followFilter = z.enum(["due", "week", "unset"]);
export type IntentFilter = z.infer<typeof intentFilter>;
export type FollowFilter = z.infer<typeof followFilter>;

export const candidateFilters = z.object({
	owner: z.string().min(1).max(64).optional(),
	pendingOnly: z.literal(true).optional(),
	intent: intentFilter.optional(),
	follow: followFilter.optional(),
	sort: z.enum(["follow", "recent", "name"]).optional(),
});
export type CandidateFilters = z.infer<typeof candidateFilters>;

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
		people: z.array(personId).min(1).max(PEOPLE_BATCH_MAX),
		toUserId: personId.nullable(),
	}),
]);
export type OwnerMutation = z.infer<typeof ownerMutation>;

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

export const touchTakeover = z.enum(["direct", "confirm"]);
export type TouchTakeover = z.infer<typeof touchTakeover>;

/** 接手他人近期跟进保护期内的候选人须显式确认；管理员与本人不受保护期限制。预检与落库共用。 */
export function takeoverNeedsConfirm(
	person: { ownerId: string | null; ownerProtected: boolean },
	viewer: { id: string; admin: boolean },
): boolean {
	return (
		person.ownerId !== null &&
		person.ownerId !== viewer.id &&
		person.ownerProtected &&
		!viewer.admin
	);
}

export const protectedOwnerWarning = (owner: string) =>
	`${owner} 正处于近期跟进保护期，确认已和对方沟通后再接管`;

export const protectedOwnerRefusal = (owner: string) =>
	`${owner} 正处于近期跟进保护期，请确认沟通后再接管`;
