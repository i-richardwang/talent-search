import { compileCondition } from "#/capabilities/search/compile";
import type {
	Condition,
	ExperienceCondition,
	PersonCondition,
	PersonDim,
	PersonMode,
} from "#/capabilities/search/condition";
import type { SearchFilters } from "#/capabilities/search/params";
import { type Claim, isClaim } from "#/capabilities/search/query";

type Some = [string, ...string[]];

const some = (value: string | readonly string[]): Some =>
	(typeof value === "string" ? [value] : [...value]) as Some;

export function claim(
	what: string | readonly string[],
	over: Partial<ExperienceCondition> = {},
): ExperienceCondition {
	return { about: "experience", mode: "must", what: some(what), ...over };
}

export function compiledClaim(
	what: string | readonly string[],
	over: Partial<ExperienceCondition> = {},
): Claim {
	const c = compileCondition(claim(what, over));
	if (!isClaim(c)) throw new Error("写的不是一条经历主张");
	return c;
}

export function person(
	field: PersonCondition["field"],
	values: string | readonly string[],
	mode: PersonMode = "must",
): PersonCondition {
	return { about: "person", mode, field, values: some(values) };
}

const PERSON_DIMS = [
	"level",
	"education",
	"recruitment",
	"schoolTier",
	"overseas",
] as const satisfies readonly PersonDim[];

export function asConditions(
	pick: SearchFilters,
	base: ExperienceCondition,
): Condition[] {
	const out: Condition[] = [
		{
			...base,
			...(pick.kind && { kind: pick.kind }),
			...(pick.companyTag?.length && { companyTag: some(pick.companyTag) }),
		},
	];
	for (const field of PERSON_DIMS) {
		const values = pick[field];
		if (values?.length) out.push(person(field, values));
	}
	if (pick.school?.length) out.push(person("school", pick.school));
	if (pick.company?.length)
		out.push({
			about: "experience",
			mode: "must",
			company: some(pick.company),
		});
	if (pick.department?.length)
		out.push({
			about: "experience",
			mode: "must",
			department: some(pick.department),
		});
	return out;
}

export const sleeper = {
	label: "睡一会儿",
	mode: "must",
	from: "person",
	where: "pg_sleep(1) is not null",
};

export const lately = {
	label: "最近有过绩效",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from rating r where r.person_id = p.person_id and r.period_end >= current_date - :days)",
	params: { days: "九十" },
};
