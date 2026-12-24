import {
	activeDimKeys,
	DIMENSIONS,
	type DimKey,
	dimId,
	dimOption,
	dimPicked,
	type Facet,
	isMulti,
} from "#/kernel/dimensions";
import type { ModuleSet } from "#/kernel/modules";
import { NAME_LABEL } from "#/kernel/search/condition-label";
import type { Facets } from "#/kernel/search/result";
import type { View } from "./view-params";

type FilterOption = {
	value: string;
	label: string;
	n: number;
};

export type FilterField = {
	key: DimKey;
	title: string;
	values: string[];
	options: FilterOption[];
	multi: boolean;
	set: (values: string[]) => Partial<View>;
};

export type TextFilter = {
	key: "company" | "department" | "school";
	title: string;
	value: string;
	clear: Partial<View>;
};

/** 将 URL 中已选但当前分面未出现的取值以 n=0 补至首位，确保用户可取消勾选。 */
function rows(key: DimKey, candidates: Facet[], picked: unknown[]): Facet[] {
	const absent = picked.filter(
		(p) =>
			!candidates.some(
				(c) => dimId(key, c.value) === dimId(key, p as Facet["value"]),
			),
	) as Facet["value"][];
	return [...absent.map((value) => ({ value, n: 0 })), ...candidates];
}

function field(key: DimKey, facets: Facets | null, view: View): FilterField {
	const picked = dimPicked(view[key]);
	const all = rows(key, (facets?.[key] ?? []) as Facet[], picked);
	const values = picked.map((v) => dimId(key, v));
	return {
		key,
		title: DIMENSIONS[key].label,
		values,
		options: all.map((r) => ({
			value: dimId(key, r.value),
			label: dimOption(key, r.value),
			n: r.n,
		})),
		multi: isMulti(key),
		set: (next) => write(key, next, all),
	};
}

/** 按分面候选顺序写回，确保同一组选择对应唯一 URL 参数顺序。 */
function write(key: DimKey, ids: string[], all: Facet[]): Partial<View> {
	const kept = all
		.filter((r) => ids.includes(dimId(key, r.value)))
		.map((r) => r.value);
	if (kept.length === 0) return { [key]: undefined };
	return {
		[key]: isMulti(key) ? kept : kept[0],
	};
}

/** 名单没出来时没有分面，只留已经选上的取值，好让人取消。 */
export function filterFields(
	facets: Facets | null,
	view: View,
	modules: ModuleSet,
): FilterField[] {
	return activeDimKeys(modules).map((key) => field(key, facets, view));
}

export function textFilters(view: View): TextFilter[] {
	const out: TextFilter[] = [];
	if (view.company)
		out.push({
			key: "company",
			title: NAME_LABEL.company,
			value: view.company.join(" / "),
			clear: { company: undefined },
		});
	if (view.department)
		out.push({
			key: "department",
			title: NAME_LABEL.department,
			value: view.department.join(" / "),
			clear: { department: undefined },
		});
	if (view.school)
		out.push({
			key: "school",
			title: NAME_LABEL.school,
			value: view.school.join(" / "),
			clear: { school: undefined },
		});
	return out;
}
