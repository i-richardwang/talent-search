export const EXPERIENCE_TYPES = ["work", "internship", "project"] as const;

export type ExperienceType = (typeof EXPERIENCE_TYPES)[number];

export const EXPERIENCE_TYPE_NAMES: Record<ExperienceType, string> = {
	work: "全职工作",
	internship: "实习",
	project: "项目经历",
};

export function isExperienceType(value: unknown): value is ExperienceType {
	return EXPERIENCE_TYPES.some((type) => type === value);
}
