import { dots, years } from "#/lib/format";
import { routeLabel } from "#/search/evidence";
import { type ClaimBasis, type Evidence, placeOf } from "#/search/result";

export function evidenceField(evidence: Evidence): {
	label: string;
	value: string | null;
	context: string;
} {
	const label = routeLabel(evidence.route);
	switch (evidence.route) {
		case "role":
			return {
				label,
				value: dots(evidence.title, placeOf(evidence)),
				context: evidence.seq,
			};
		case "title":
			return { label, value: evidence.title, context: placeOf(evidence) };
		case "description":
			return {
				label,
				value: null,
				context: dots(evidence.title, placeOf(evidence)),
			};
		case "skill":
			return {
				label,
				value:
					evidence.phrase === null
						? null
						: dots(evidence.engagement, evidence.phrase),
				context: dots(evidence.title, placeOf(evidence)),
			};
	}
}

export function tenureOf(evidence: Evidence, basis: ClaimBasis) {
	return {
		label:
			basis.segments > 1
				? "累计"
				: evidence.kind === "external"
					? "外部"
					: "公司内",
		duration: years(basis.months),
	};
}

export function evidenceText(evidence: Evidence, basis: ClaimBasis) {
	const field = evidenceField(evidence);
	const tenure = tenureOf(evidence, basis);
	return dots(
		[field.label, field.value ?? field.context].filter(Boolean).join(" "),
		field.value === null ? null : field.context,
		`${tenure.label} ${tenure.duration}`,
	);
}
