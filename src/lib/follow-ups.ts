import { z } from "zod";
import { followFilter, intentFilter } from "#/lib/talent-pool";

const followUpView = z.enum(["due", "owned"]);

export const followUpFilters = z.object({
	view: followUpView.optional(),
	intent: intentFilter.optional(),
	/** 仅在 view=owned 时生效（due 视图本身已限定到期）。 */
	follow: followFilter.optional(),
	sort: z.enum(["follow", "recent", "name"]).optional(),
});
export type FollowUpFilters = z.infer<typeof followUpFilters>;
