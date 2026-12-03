import { z } from "zod";
import { followFilter, intentFilter } from "#/lib/talent-pool";

/** 「待跟进」是默认视图，地址上不写；「全部」写 `view=owned`。 */
const followUpView = z.enum(["due", "owned"]);

export const followUpFilters = z.object({
	view: followUpView.optional(),
	intent: intentFilter.optional(),
	/** 只属于「全部」：「待跟进」本身就是到期这一档。 */
	follow: followFilter.optional(),
	sort: z.enum(["follow", "recent", "name"]).optional(),
});
export type FollowUpFilters = z.infer<typeof followUpFilters>;
