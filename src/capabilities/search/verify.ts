import "@tanstack/react-start/server-only";
import { and, eq } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import type { SearchFilters } from "#/kernel/search/params";
import { VERIFY_PEOPLE_MAX } from "#/kernel/search/verification";
import { db } from "#/platform/db";
import { searchTurn } from "#/platform/db/schema";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { verificationInputs } from "./execute";
import { readSegments, segmentTexts } from "./judged";
import { rubricVersion } from "./verdict";

export { VERIFY_PEOPLE_MAX };

export async function loadVerificationPlan(
	ownerId: string,
	turnId: string,
	personIds: readonly string[],
	filters: SearchFilters = {},
	{ force = false }: { force?: boolean } = {},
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
	const { spec } = turn;
	const version = rubricVersion();
	// 重新核验时已有结论的段也重读一遍，新结论覆盖旧结论。
	const unsettled = <S extends { result: unknown }>(segments: S[]) =>
		force ? segments : segments.filter((s) => !s.result);
	const { people, segments } = await withCorpusSnapshot(
		{ chain: turn.chain },
		async (store) => {
			const people = await verificationInputs(store, spec, filters, ids);
			const pending = people.flatMap((p) =>
				p.claims.flatMap((c) => unsettled(c.segments)),
			);
			const segments = await readSegments(store, [
				...new Set(pending.map((s) => s.experienceId)),
			]);
			return { people, segments };
		},
	);
	const texts = await segmentTexts(segments);
	return {
		ready: true as const,
		version,
		force,
		people: people.map(({ personId, claims }) => ({
			personId,
			claims: claims.map((c) => ({
				...c,
				pending: unsettled(c.segments).map(({ experienceId }) => {
					const text = texts.get(experienceId);
					if (!text) throw new DomainError("经历不可见");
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
}
export type VerificationPlan = Extract<
	Awaited<ReturnType<typeof loadVerificationPlan>>,
	{ ready: true }
>;
