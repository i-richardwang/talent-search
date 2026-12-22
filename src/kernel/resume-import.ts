import { z } from "zod";
import { resumeSchema } from "./resume";
import { touchSchema } from "./touch";
import { profileRange } from "./visibility";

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

type Job = {
	id: number;
	company: string;
	title: string;
	start: string;
	end: string | null;
};

export type IdentityCandidate = {
	personId: string;
	name: string;
	school: string;
	education: string;
	jobs: Job[];
};
