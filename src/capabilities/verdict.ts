import { roleLine } from "#/kernel/person-status";
import type { PreviewDiffEntry } from "#/kernel/workspace-ops";
import type { PersonFact } from "./facts";
import type { Verdict } from "./registry";

export const blocked = (target: string, reason: string): Verdict => ({
	status: "blocked",
	target,
	diff: [],
	reason,
});

export const change = (
	field: string,
	before: string | null | undefined,
	after: string | null | undefined,
): PreviewDiffEntry[] =>
	(before ?? null) === (after ?? null)
		? []
		: [{ field, before: before ?? null, after: after ?? null }];

export const personLabel = (p: PersonFact) => {
	const role = roleLine(p);
	return role ? `${p.name}（${role}）` : p.name;
};
