import "@tanstack/react-start/server-only";
import { and, eq } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import type { SearchFilters } from "#/kernel/search/params";
import {
	claimStanding,
	needsVerification,
	type Standing,
	standingOf,
	VERIFY_FRONTIER,
	VERIFY_PEOPLE_MAX,
	type VerificationClaim,
} from "#/kernel/search/verification";
import { db } from "#/platform/db";
import { searchTurn } from "#/platform/db/schema";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { type VerificationPick, verificationInputs } from "./execute";
import { readSegments, type SegmentText, segmentTexts } from "./judged";
import type { Ranked } from "./rank";
import { rubricVersion } from "./verdict";

/**
 * 这次核验看谁：frontier 是排在最前的一批，只由检索事实决定，重试与刷新都落在同一批人上；
 * more 接着往后看下一批；people 是指定的人，force 时已有结论的段也重读一遍。
 */
export type VerifySelection =
	| { mode: "frontier" }
	| { mode: "more" }
	| { mode: "people"; personIds: readonly string[]; force?: boolean };

export type PlannedClaim = VerificationClaim & {
	label: string;
	criterion: string;
	pending: (SegmentText & { experienceId: number })[];
};

export type VerificationPlan = {
	ready: true;
	version: string;
	force: boolean;
	/** 选中范围内不必再看的人数。 */
	settled: { confirmed: number; excluded: number };
	/** 按核验先后；每个人的条件顺序一致。 */
	people: { personId: string; claims: PlannedClaim[] }[];
};

export function standingsIn(claims: readonly VerificationClaim[]) {
	return claims.map(({ mode, segments }) =>
		claimStanding(
			mode,
			segments.map(({ result }) => ({
				verdict: result?.verdict ?? null,
				score: result?.score ?? null,
			})),
		),
	);
}

export async function loadVerificationPlan(
	ownerId: string,
	turnId: string,
	selection: VerifySelection,
	filters: SearchFilters = {},
): Promise<VerificationPlan | { ready: false } | null> {
	const force = selection.mode === "people" && selection.force === true;
	const settled = { confirmed: 0, excluded: 0 };
	const settle = (standing: Standing) => {
		if (standing === "excluded") settled.excluded++;
		else settled.confirmed++;
	};
	const pick = pickOf(selection, (row) => settle(row.standing));
	const [turn] = await db
		.select({ spec: searchTurn.spec, chain: searchTurn.rootTurnId })
		.from(searchTurn)
		.where(and(eq(searchTurn.ownerId, ownerId), eq(searchTurn.id, turnId)));
	if (!turn) return null;
	if (!turn.spec) return { ready: false };
	const { spec } = turn;
	const version = rubricVersion();
	const { people, segments } = await withCorpusSnapshot(
		{ chain: turn.chain },
		async (store) => {
			const found = await verificationInputs(store, spec, filters, pick);
			const people = found.flatMap((person) => {
				if (force) return [{ ...person, claims: person.claims.map(unread) }];
				const standings = standingsIn(person.claims);
				if (needsVerification(standings)) return [person];
				settle(standingOf(standings));
				return [];
			});
			const segments = await readSegments(store, [
				...new Set(
					people.flatMap((p) => p.claims.flatMap((c) => pendingIn(c))),
				),
			]);
			return { people, segments };
		},
	);
	const texts = await segmentTexts(segments);
	return {
		ready: true,
		version,
		force,
		settled,
		people: people.map(({ personId, claims }) => ({
			personId,
			claims: claims.map((claim) => ({
				...claim,
				pending: pendingIn(claim).map((experienceId) => {
					const text = texts.get(experienceId);
					if (!text) throw new DomainError("经历不可见");
					return { experienceId, ...text };
				}),
			})),
		})),
	};
}

function pickOf(
	selection: VerifySelection,
	onSettled: (row: Ranked) => void,
): VerificationPick {
	switch (selection.mode) {
		case "people": {
			const personIds = [...new Set(selection.personIds)];
			if (!personIds.length || personIds.length > VERIFY_PEOPLE_MAX)
				throw new RangeError("核验人数超出范围");
			return { personIds };
		}
		case "more":
			return {
				choose: (queue) =>
					queue.filter((row) => row.unsettled).slice(0, VERIFY_FRONTIER),
			};
		case "frontier":
			return {
				choose: (queue) =>
					queue.slice(0, VERIFY_FRONTIER).filter((row) => {
						if (!row.unsettled) onSettled(row);
						return row.unsettled;
					}),
			};
	}
}

const pendingIn = ({ segments }: VerificationClaim) =>
	segments.flatMap((s) => (s.result ? [] : [s.experienceId]));

const unread = <C extends VerificationClaim>(claim: C): C => ({
	...claim,
	segments: claim.segments.map(({ experienceId }) => ({
		experienceId,
		result: null,
	})),
});
