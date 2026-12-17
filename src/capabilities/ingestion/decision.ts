import { z } from "zod";
import { resumeSchema } from "#/kernel/resume";
import { touchSchema } from "#/kernel/touch";
import { profileRange } from "#/kernel/visibility";

const edits = {
	draft: resumeSchema.optional(),
	touch: touchSchema.nullish(),
	range: profileRange.optional(),
};

export const decisionSchema = z.discriminatedUnion("action", [
	z.object({ action: z.literal("new"), ...edits }),
	z.object({
		action: z.literal("link"),
		personId: z.string().min(1),
		...edits,
	}),
	z.object({ action: z.literal("cancel") }),
]);
export type Decision = z.infer<typeof decisionSchema>;
