import type { Mode } from "./condition";

export const VERIFY_PEOPLE_MAX = 25;

export type Verdict = "fit" | "borderline" | "unfit";
export type VerificationStatus = Verdict | "pending";
export type SegmentVerdict = {
	verdict: Verdict;
	score: number | null;
	quote: string | null;
	reason: string | null;
};
export type ClaimVerification = Omit<SegmentVerdict, "verdict"> & {
	conditionId: string;
	mode: Mode;
	status: VerificationStatus;
	experienceId: number | null;
};
export type PersonVerification = {
	personId: string;
	status: VerificationStatus;
	claims: ClaimVerification[];
	failed?: boolean;
};
export type VerifyStreamEvent =
	| { type: "person"; result: PersonVerification }
	| { type: "done"; verified: number; cached: number; failed: number };

export type VerificationClaim = {
	conditionId: string;
	mode: Mode;
	segments: readonly { experienceId: number; result: SegmentVerdict | null }[];
};

function aggregateClaim({
	conditionId,
	mode,
	segments,
}: VerificationClaim): ClaimVerification {
	const empty = {
		conditionId,
		mode,
		score: null,
		quote: null,
		reason: null,
		experienceId: null,
	};
	for (const status of ["fit", "borderline"] as const) {
		let best: ClaimVerification | null = null;
		for (const { experienceId, result } of segments) {
			if (
				result?.verdict !== status ||
				(best && (best.score ?? 0) >= (result.score ?? 0))
			)
				continue;
			best = {
				conditionId,
				mode,
				status,
				experienceId,
				score: result.score,
				quote: result.quote,
				reason: result.reason,
			};
		}
		if (best) return best;
	}
	if (segments.some((s) => !s.result)) return { ...empty, status: "pending" };
	const first = segments[0];
	return {
		...empty,
		status: "unfit",
		experienceId: first?.experienceId ?? null,
		reason: first?.result?.reason ?? null,
	};
}

export function aggregatePersonVerification(
	personId: string,
	inputs: readonly VerificationClaim[],
): PersonVerification {
	const claims = inputs.map(aggregateClaim);
	const required = claims.filter((c) => c.mode !== "boost");
	if (!required.length) {
		const status =
			(["fit", "borderline", "pending", "unfit"] as const).find((s) =>
				claims.some((c) => c.status === s),
			) ?? "fit";
		return { personId, status, claims };
	}
	const status = required.some(
		(c) => c.status === (c.mode === "exclude" ? "fit" : "unfit"),
	)
		? "unfit"
		: required.every(
					(c) => c.status === (c.mode === "exclude" ? "unfit" : "fit"),
				)
			? "fit"
			: required.some((c) => c.status === "borderline")
				? "borderline"
				: "pending";
	return { personId, status, claims };
}

export function needsVerification(v: PersonVerification): boolean {
	return v.claims.some((c) => c.status === "pending");
}
