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

export const EXPERIENCE_KINDS = ["internal", "external"] as const;
export type ExperienceKind = (typeof EXPERIENCE_KINDS)[number];

/** 一段经历被搜到的来源：任职记录、岗位、简历原文、技能。 */
export const ROUTES = ["role", "title", "description", "skill"] as const;
export type Route = (typeof ROUTES)[number];

export type CompanyMeta = {
	company_tag?: string;
	nature?: string;
};

/** 经历表里界面与检索结果用得到的字段；与数据库行同形，由测试对齐。 */
export type ExperienceRecord = {
	id: number;
	personId: string;
	kind: ExperienceKind;
	experienceType: ExperienceType;
	startDate: string;
	endDate: string | null;
	company: string;
	department: string;
	departmentPath: string;
	companyMeta: CompanyMeta | null;
	title: string;
	seqL1: string;
	seqL2: string;
	seqL3: string;
	seqInferredL1: string;
	seqInferredL2: string;
	level: string;
	description: string;
	months: number;
};
