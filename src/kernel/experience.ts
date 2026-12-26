import { dots } from "./format";
import { ORG_SEPARATOR } from "./org";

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

/** 一段经历被搜到的来源：任职记录、岗位、简历原文、技能、任职部门、公司。 */
export const ROUTES = [
	"role",
	"title",
	"description",
	"skill",
	"department",
	"company",
] as const;
export type Route = (typeof ROUTES)[number];

export const ROUTE_LABEL: Record<Route, string> = {
	role: "任职记录",
	title: "岗位",
	description: "简历原文",
	skill: "技能",
	department: "任职部门",
	company: "公司",
};

/** 存进说法词典的几处短文字；简历原文不进词典，留在经历行里按行级安全就地匹配。 */
export const DICTIONARY_ROUTES = [
	"role",
	"title",
	"skill",
	"department",
	"company",
] as const satisfies readonly Route[];
export type DictionaryRoute = (typeof DICTIONARY_ROUTES)[number];

/** 直接说明本人做什么的几处；原文、部门与公司名只是旁证。 */
export const STRONG_ROUTES = [
	"role",
	"title",
	"skill",
] as const satisfies readonly Route[];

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

export type RegisteredFields = Pick<
	ExperienceRecord,
	| "kind"
	| "company"
	| "department"
	| "departmentPath"
	| "title"
	| "seqL1"
	| "seqL2"
	| "seqL3"
>;

/** 任职部门的全部文字：登记的部门名不在路径上时接在末段，两处写的不一样也都搜得到。迁移 0010 里有同一规则的 SQL。 */
export function departmentText({
	kind,
	department,
	departmentPath,
}: Pick<ExperienceRecord, "kind" | "department" | "departmentPath">): string {
	if (kind !== "internal") return "";
	const listed = departmentPath.split(ORG_SEPARATOR).includes(department);
	return [departmentPath, listed ? "" : department]
		.filter(Boolean)
		.join(ORG_SEPARATOR);
}

/**
 * 一段经历登记在案的短文字。说法词典与核验读的文字都只从这里取，
 * 核验读得到的字就一定搜得到；公司内没有公司名，外部没有部门与登记序列。
 */
export function registeredTexts(s: RegisteredFields) {
	const internal = s.kind === "internal";
	return {
		department: departmentText(s),
		company: internal ? "" : s.company,
		sequence: internal ? dots(s.seqL1, s.seqL2, s.seqL3) : "",
		title: s.title,
	};
}
