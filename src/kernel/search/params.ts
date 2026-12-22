import {
	DIM_KEYS,
	type Picked,
	parsePicked,
	textList,
} from "#/kernel/dimensions";
import type { ModuleSet } from "#/kernel/modules";
import { RESULT_MAX, RESULT_PAGE } from "./weights";

export type SearchFilters = Picked & {
	company?: readonly string[];
	department?: readonly string[];
	school?: readonly string[];
};

function nameList(raw: unknown) {
	return textList(Array.isArray(raw) ? raw : [raw]);
}

export function sanitizeFilters(
	value: unknown,
	modules: ModuleSet,
): SearchFilters {
	const raw = (value ?? {}) as Record<string, unknown>;
	const filters: SearchFilters = { ...parsePicked(raw, modules) };
	const company = nameList(raw.company);
	if (company) filters.company = company;
	const department = nameList(raw.department);
	if (department) filters.department = department;
	const school = nameList(raw.school);
	if (school) filters.school = school;
	return filters;
}

export const FILTER_KEYS = [
	...DIM_KEYS,
	"company",
	"department",
	"school",
] as const satisfies readonly (keyof SearchFilters)[];

export function narrows(filters: SearchFilters) {
	return FILTER_KEYS.some((key) => filters[key] !== undefined);
}

/** 同一次搜索的两份名单：已确认的人，与核验后不符的人。 */
export type RosterView = "roster" | "excluded";

export function sanitizeRosterView(value: unknown): RosterView {
	return value === "excluded" ? "excluded" : "roster";
}

export function sanitizeLimit(value: unknown): number {
	const limit = Number(value);
	if (!Number.isInteger(limit) || limit <= 0) return RESULT_PAGE;
	return Math.min(limit, RESULT_MAX);
}
