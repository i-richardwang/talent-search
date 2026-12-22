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
	VERIFY_PEOPLE_MAX,
	type VerificationClaim,
	type VerifyWindow,
} from "#/kernel/search/verification";
import { withCorpusSnapshot } from "#/platform/db/snapshot";
import { type VerificationPick, verificationInputs } from "./execute";
import { readSegments, type SegmentText, segmentTexts } from "./judged";
import type { Ranked } from "./rank";
import { ownTurn } from "./turn-store";
import { rubricVersion } from "./verdict";

/** 按候选人先后挑人来看；先后只由检索事实决定，重试与刷新都落在同一批人上。 */
type QueueSelection =
	/** 排在最前的一批。 */
	| { mode: "frontier" }
	/** 从 after 往后接着看一批；已看完的跳过，读不成的人也不挡住后面的。 */
	| { mode: "more"; after?: number; queueHash?: string }
	/** 只重读上次挑中的那几位里还没看完的，绝不多看别人。 */
	| { mode: "retry"; positions: readonly number[]; queueHash: string };

/** people 是指定的人，force 时已有结论的段也重读一遍。 */
export type VerifySelection =
	| QueueSelection
	| { mode: "people"; personIds: readonly string[]; force?: boolean };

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

export function selectFrom(
	queue: readonly Ranked[],
	selection: QueueSelection,
): VerifyWindow {
	const queueHash = queueHashOf(queue);
	const unsettledAt = (at: number) => queue[at]?.unsettled === true;
	/** 从 start 起挑最多一批没看完的人；cursor 停在最后挑中的一位之后，之前不会漏下没挑的。 */
	const scan = (start: number, end: number): VerifyWindow => {
		const picked: number[] = [];
		let cursor = Math.min(start, queue.length);
		for (
			;
			cursor < Math.min(end, queue.length) && picked.length < VERIFY_FRONTIER;
			cursor++
		)
			if (unsettledAt(cursor)) picked.push(cursor);
		return { queueHash, cursor, picked };
	};
	switch (selection.mode) {
		case "frontier":
			return scan(0, VERIFY_FRONTIER);
		case "retry": {
			// 候选人已经换过，原来的位置指的不再是那些人：宁可什么也不读，由页面按新名单重来。
			const known = selection.queueHash === queueHash;
			const picked = known ? selection.positions.filter(unsettledAt) : [];
			return { queueHash, cursor: 0, picked: picked.sort((a, b) => a - b) };
		}
		case "more": {
			const moved = selection.queueHash && selection.queueHash !== queueHash;
			const after = moved ? 0 : (selection.after ?? 0);
			const next = scan(after, queue.length);
			// 后面已经没有可看的，回头补前面没看完的。
			return next.picked.length > 0 || after === 0
				? next
				: scan(0, queue.length);
		}
	}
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
	let window: VerifyWindow | undefined;
	const choose = (queue: readonly Ranked[]) => {
		if (selection.mode === "people") return queue;
		window = selectFrom(queue, selection);
		const { cursor, picked } = window;
		if (selection.mode === "frontier")
			for (const row of queue.slice(0, cursor))
				if (!row.unsettled) settle(row.standing);
		return picked.flatMap((at) => queue[at] ?? []);
	};
	const pick: VerificationPick =
		selection.mode === "people"
			? { personIds: named(selection.personIds) }
			: { choose };
	const version = rubricVersion();
	const planned = await withCorpusSnapshot(
		{ account: ownerId },
		async (store) => {
			const turn = await ownTurn(store, ownerId, turnId);
			if (!turn?.spec) return turn && { ready: false as const };
			const found = await verificationInputs(store, turn.spec, filters, pick);
			const people = found.flatMap((person) => {
				if (force) return [{ ...person, claims: person.claims.map(unread) }];
				const standings = claimsVerified(person.claims);
				if (needsVerification(standings)) return [person];
				settle(standingOf(standings));
				return [];
			});
			const segments = await readSegments(store, [
				...new Set(people.flatMap((p) => p.claims.flatMap(pendingIn))),
			]);
			return { ready: true as const, people, segments };
		},
	);
	if (!planned?.ready) return planned;
	const { people, segments } = planned;
	const texts = await segmentTexts(segments);
	return {
		ready: true,
		version,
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

const unread = <C extends VerificationClaim>(claim: C): C => ({
	...claim,
	segments: claim.segments.map((segment) => ({ ...segment, result: null })),
});
