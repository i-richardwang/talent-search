/**
 * 经历类型：全职工作、实习、独立科研/校园/开源项目。
 * 公司内任职与待业段固定为 `work`，外部经历可区分三类，共用一套说法、解析、检索与排序。
 */
export const EXPERIENCE_TYPES = ["work", "internship", "project"] as const;

export type ExperienceType = (typeof EXPERIENCE_TYPES)[number];

export const EXPERIENCE_TYPE_NAMES: Record<ExperienceType, string> = {
	work: "全职工作",
	internship: "实习",
	project: "项目经历",
};

export function isExperienceType(value: unknown): value is ExperienceType {
	return EXPERIENCE_TYPES.includes(value as ExperienceType);
}
