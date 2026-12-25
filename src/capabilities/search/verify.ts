import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { DomainError } from "#/kernel/errors";
import type { SearchFilters } from "#/kernel/search/params";
import {
	claimsVerified,
	needsVerification,
	type Standing,
	standingOf,
	VERIFY_FRONTIER,
	type VerificationClaim,
	type VerifyWindow,
} from "#/kernel/search/verification";
import type { QueueSelection } from "#/kernel/search/verification-queue";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { type VerificationPick, verificationInputs } from "./execute";
import { readSegments, type SegmentText, segmentTexts } from "./judged";
import type { Ranked } from "./rank";
import { ownTurn } from "./turn-store";
import { rubricVersion } from "./verdict";

const VERIFY_PEOPLE_MAX = 25;

export type VerifySelection =
	| QueueSelection
	| { mode: "people"; personIds: readonly string[] };

export type PlannedClaim = VerificationClaim & {
	criterion: string;
	pending: (SegmentText & { experienceId: number })[];
};

export type VerificationPlan = {
	ready: true;
	version: string;
	/** 指定人员核验时没有。 */
	window?: VerifyWindow;
	/** 选中范围内不必再看的人数。 */
	settled: { confirmed: number; excluded: number };
	/** 按核验先后；每个人的条件顺序一致。 */
	people: { personId: string; claims: PlannedClaim[] }[];
};

export function queueHashOf(queue: readonly { personId: string }[]): string {
	return createHash("sha256")
		.update(queue.map((row) => row.personId).join("\n"))
		.digest("hex")
		.slice(0, 16);
}

export function selectFrom<T extends Pick<Ranked, "personId" | "unsettled">>(
	queue: readonly T[],
	selection: QueueSelection,
) {
	const queueHash = queueHashOf(queue);
	const scan = (start: number, end: number) => {
		const people: T[] = [];
		let cursor = Math.min(start, queue.length);
		while (cursor < end && people.length < VERIFY_FRONTIER) {
			const person = queue[cursor++];
			if (person?.unsettled) people.push(person);
		}
		return { window: { queueHash, cursor }, people };
	};
	if (selection.mode === "frontier")
		return scan(0, Math.min(VERIFY_FRONTIER, queue.length));

	// 持续读不成的人不能挡住后面的人，走到队尾后再回头补。
	const after = selection.queueHash === queueHash ? selection.after : 0;
	const next = scan(after, queue.length);
	return next.people.length || !after ? next : scan(0, queue.length);
}

export async function loadVerificationPlan(
	ownerId: string,
	turnId: string,
	selection: VerifySelection,
	filters: SearchFilters = {},
): Promise<VerificationPlan | { ready: false } | null> {
	const settled = { confirmed: 0, excluded: 0 };
	const settle = (standing: Standing) => {
		if (standing === "excluded") settled.excluded++;
		else settled.confirmed++;
	};
	let window: VerifyWindow | undefined;
	const choose = (scope: QueueSelection) => (queue: readonly Ranked[]) => {
		const selected = selectFrom(queue, scope);
		window = selected.window;
		if (scope.mode === "frontier")
			for (const row of queue.slice(0, window.cursor))
				if (!row.unsettled) settle(row.standing);
		return selected.people;
	};
	const pick: VerificationPick =
		selection.mode === "people"
			? { personIds: named(selection.personIds) }
			: { choose: choose(selection) };
	const planned = await withCorpusSnapshot(
		{ account: ownerId },
		async (store) => {
			const turn = await ownTurn(store, ownerId, turnId);
			if (!turn?.spec) return turn && { ready: false as const };
			const found = await verificationInputs(store, turn.spec, filters, pick);
			const people = found.flatMap((person) => {
				const standings = claimsVerified(person.claims);
				if (needsVerification(standings)) return [person];
				settle(standingOf(standings));
				return [];
			});
			const segments = await readSegments(store, [
				...new Set(people.flatMap((p) => p.claims.flatMap(pendingIn))),
			]);
			return {
				ready: true as const,
				privateTerms: turn.privateTerms,
				version: rubricVersion(turn.spec),
				people,
				segments,
			};
		},
	);
	if (!planned?.ready) return planned;
	const { people, segments } = planned;
	const texts = await segmentTexts(segments, planned.privateTerms);
	return {
		ready: true,
		version: planned.version,
		window,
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

function named(ids: readonly string[]): string[] {
	const personIds = [...new Set(ids)];
	if (!personIds.length || personIds.length > VERIFY_PEOPLE_MAX)
		throw new RangeError("核验人数超出范围");
	return personIds;
}

/** 已成定局的条件不必再读，哪怕还有段没有结论。 */
const pendingIn = (claim: VerificationClaim) =>
	claimsVerified([claim])[0]?.complete
		? []
		: claim.segments.flatMap((s) => (s.result ? [] : [s.experienceId]));
