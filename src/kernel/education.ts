export const EDUCATION_LADDER = [
	"高中及以下",
	"大专",
	"本科",
	"硕士",
	"博士",
] as const;

export function educationRank(education: string) {
	const index = (EDUCATION_LADDER as readonly string[]).indexOf(education);
	return index < 0 ? null : index + 1;
}

export function parseGraduationYear(value: unknown): number | null | "invalid" {
	if (value == null || value === "") return null;
	if (typeof value !== "number" && typeof value !== "string") return "invalid";
	const raw = String(value).trim();
	const year = Number(raw);
	return /^\d{4}$/.test(raw) && year >= 1950 && year <= 2100 ? year : "invalid";
}

export function yearOfGraduationDate(date: string | null) {
	if (!date || !/^\d{4}(?:[-/]\d{2}(?:[-/]\d{2})?)?$/.test(date)) return null;
	const year = parseGraduationYear(date.slice(0, 4));
	return year === "invalid" ? null : year;
}

export function highestEducation<
	T extends {
		school: string;
		major: string;
		education: string;
		end: string;
		graduationYear?: number | null;
	},
>(rows: readonly T[]): T | undefined {
	return rows.reduce<T | undefined>((best, row) => {
		if (!(row.school || row.major || row.education)) return best;
		if (!best) return row;
		const rank =
			(educationRank(row.education) ?? 0) -
			(educationRank(best.education) ?? 0);
		return rank > 0 ||
			(rank === 0 &&
				(row.graduationYear ?? yearOfGraduationDate(row.end) ?? 0) >
					(best.graduationYear ?? yearOfGraduationDate(best.end) ?? 0))
			? row
			: best;
	}, undefined);
}

export function educationSpan(
	start: string | null | undefined,
	end: string | null | undefined,
	year: number | null | undefined,
) {
	if (end === "至今") return start ? `${start} 至今` : "在读";
	const cohort = year ? `${year} 届` : "";
	if (start && (end || cohort)) return `${start} 至 ${end || cohort}`;
	if (start) return `${start} 入学`;
	if (end) return `${end} 毕业`;
	return cohort;
}
