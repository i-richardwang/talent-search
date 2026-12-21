import { z } from "zod";
import { followFilter, intentFilter } from "./candidates";
import type { TablePage } from "./paging";
import type { PersonCard } from "./person";
import type { PersonRole } from "./person-status";
import type { MemberStage } from "./sourcing-list";

const followUpView = z.enum(["due", "owned"]);

export const followUpFilters = z.object({
	view: followUpView.optional(),
	intent: intentFilter.optional(),
	/** 仅在 view=owned 时生效（due 视图本身已限定到期）。 */
	follow: followFilter.optional(),
	sort: z.enum(["follow", "recent", "name"]).optional(),
});
export type FollowUpFilters = z.infer<typeof followUpFilters>;

export type FollowFields = Pick<
	PersonCard,
	| "ownerId"
	| "ownerName"
	| "ownerProtected"
	| "touchIntent"
	| "lastTouchedAt"
	| "nextFollowUpAt"
>;

export type FollowUpRow = PersonRole &
	FollowFields & {
		personId: string;
		name: string;
		latestNotes: string;
		lists: { id: string; name: string; stage: MemberStage }[];
	};

export type FollowUpsData = { owns: boolean; table: TablePage<FollowUpRow> };
