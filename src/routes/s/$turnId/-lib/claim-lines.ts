import { bestEvidencePerClaim } from "#/kernel/search/evidence";
import type { Claim } from "#/kernel/search/query";
import type {
	ClaimBasis,
	Evidence,
	RankedResult,
} from "#/kernel/search/result";

export type ClaimLine = {
	claim: Claim;
	found: { evidence: Evidence; basis: ClaimBasis } | null;
};

export function claimLines(
	ranked: RankedResult | null,
	claims: Claim[],
): ClaimLine[] {
	const all = ranked?.evidence ?? [];
	const best = bestEvidencePerClaim(all, claims);
	return claims.map((claim, i) => {
		const selected = ranked?.verification.claims.find(
			(c) => c.conditionId === claim.id,
		);
		const evidence =
			selected?.experienceId != null
				? (all.find(
						(e) => e.claim === i && e.experienceId === selected.experienceId,
					) ?? best[i])
				: best[i];
		const basis = ranked?.basis[i];
		if (!evidence || !basis) return { claim, found: null };
		return { claim, found: { basis, evidence } };
	});
}

export function countedOf(evidence: Evidence[]): ReadonlySet<number> {
	return new Set(evidence.map((e) => e.experienceId));
}
