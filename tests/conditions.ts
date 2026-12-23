import {
	type ExperienceFields,
	experienceCondition,
	PERSON_FIELDS,
	type PersonField,
	personCondition,
} from "#/kernel/search/fields";
import type { SearchFilters } from "#/kernel/search/params";
import {
	type Claim,
	isClaim,
	type Mode,
	type QueryCondition,
} from "#/kernel/search/query";

const listOf = (value: string | readonly string[]) =>
	typeof value === "string" ? [value] : value;

function built(condition: QueryCondition | null): QueryCondition {
	if (!condition) throw new Error("写的不成一条条件");
	return condition;
}

export const experience = (fields: ExperienceFields) =>
	built(experienceCondition(fields));

export function claim(
	what: string | readonly string[],
	{ criterion, ...over }: ExperienceFields & { criterion?: string } = {},
): Claim {
	const c = experience({ what: listOf(what), ...over });
	if (!isClaim(c)) throw new Error("写的不是一条经历主张");
	return criterion ? { ...c, seek: { ...c.seek, criterion } } : c;
}

export const person = (
	field: PersonField,
	values: string | readonly string[],
	mode: Mode = "must",
) => built(personCondition({ field, mode, values: listOf(values) }));

export const atLeast = (
	field: PersonField,
	value: string,
	mode: Mode = "must",
) => built(personCondition({ atLeast: value, field, mode }));

export function asConditions(
	pick: SearchFilters,
	base: ExperienceFields,
): QueryCondition[] {
	return [
		experience({
			...base,
			...(pick.kind && { kind: pick.kind }),
			...(pick.companyTag?.length && { companyTag: pick.companyTag }),
		}),
		...PERSON_FIELDS.flatMap((field) => {
			const values = pick[field];
			return values?.length ? [person(field, values)] : [];
		}),
		...(pick.company?.length ? [experience({ company: pick.company })] : []),
		...(pick.department?.length
			? [experience({ department: pick.department })]
			: []),
	];
}

/** 模型写的条件：不允许的函数，解析时就拒。 */
export const sleeper = {
	label: "睡一会儿",
	mode: "must",
	from: "person",
	where: "pg_sleep(1) is not null",
};

/** 模型写的条件：形状都对，正则写坏了，执行时才报错。 */
export const lately = {
	label: "最近有过绩效",
	mode: "must",
	from: "person",
	where:
		"exists (select 1 from rating r where r.person_id = p.person_id and r.value ~ :grade)",
	params: { grade: "优(" },
};
