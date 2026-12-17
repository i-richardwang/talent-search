import { bestEvidencePerClaim } from "#/capabilities/search/evidence";
import type {
	ClaimBasis,
	Evidence,
	RankedResult,
} from "#/capabilities/search/result";
import type { Claim } from "#/kernel/search/query";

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
		const evidence = best[i];
		const basis = ranked?.basis[i];
		if (!evidence || !basis) return { claim, found: null };
		return { claim, found: { basis, evidence } };
	});
}

export function countedOf(evidence: Evidence[]): ReadonlySet<number> {
	return new Set(evidence.map((e) => e.experienceId));
}
