import "@tanstack/react-start/server-only";
import { and, eq } from "drizzle-orm";
import { VERIFY_PEOPLE_MAX } from "#/kernel/search/verification";
import { db } from "#/platform/db";
import { searchTurn } from "#/platform/db/schema";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { queryOfSpec } from "./compile";
import { verificationInputs } from "./execute";
import { readSegmentTexts } from "./judged";
import type { SearchFilters } from "./params";
import { rubricVersion } from "./verdict";

export { VERIFY_PEOPLE_MAX };

export async function loadVerificationPlan(
	ownerId: string,
	turnId: string,
	personIds: readonly string[],
	filters: SearchFilters = {},
) {
	const ids = [...new Set(personIds)];
	if (!ids.length || ids.length > VERIFY_PEOPLE_MAX)
		throw new RangeError("核验人数超出范围");
	const [turn] = await db
		.select({ spec: searchTurn.spec, chain: searchTurn.rootTurnId })
		.from(searchTurn)
		.where(and(eq(searchTurn.ownerId, ownerId), eq(searchTurn.id, turnId)));
	if (!turn) return null;
	if (!turn.spec) return { ready: false as const };
	const query = queryOfSpec(turn.spec);
	const version = rubricVersion();
	return withCorpusSnapshot({ chain: turn.chain }, async (store) => {
		const people = await verificationInputs(store, query, filters, ids);
		const pending = people.flatMap((p) =>
			p.claims.flatMap((c) => c.segments.filter((s) => !s.result)),
		);
		const texts = await readSegmentTexts(store, [
			...new Set(pending.map((s) => s.experienceId)),
		]);
		return {
			ready: true as const,
			version,
			people: people.map(({ personId, claims }) => ({
				personId,
				claims: claims.map((c) => ({
					...c,
					pending: c.segments
						.filter((s) => !s.result)
						.map(({ experienceId }) => {
							const text = texts.get(experienceId);
							if (!text) throw new Error("经历不可见");
							return {
								experienceId,
								segmentText: text.text,
								content: text.content,
								redact: text.redact,
							};
						}),
				})),
			})),
		};
	});
}
export type VerificationPlan = Extract<
	Awaited<ReturnType<typeof loadVerificationPlan>>,
	{ ready: true }
>;
