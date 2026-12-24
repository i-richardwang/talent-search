import { departmentText } from "#/kernel/experience";
import { dots, years } from "#/kernel/format";
import { orgLabel } from "#/kernel/org";
import { routeLabel } from "#/kernel/search/evidence";
import {
	type ClaimBasis,
	type Evidence,
	placeOf,
} from "#/kernel/search/result";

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
		case "department":
			return {
				label,
				value: orgLabel(departmentText(evidence)),
				context: evidence.title,
			};
		case "company":
			return { label, value: evidence.company, context: evidence.title };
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
