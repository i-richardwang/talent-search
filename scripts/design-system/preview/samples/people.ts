import { facetsOf, type PopulationFact } from "#/capabilities/search/rank";
import { overseasValue } from "#/kernel/dimensions";
import { ALL_MODULES } from "#/kernel/modules";
import { rolesOf } from "#/kernel/search/query";
import {
	type Evidence,
	emptyFacets,
	type Facets,
	type PersonDetail,
	type RankedResult,
	type SearchOutcome,
} from "#/kernel/search/result";
import {
	aggregatePersonVerification,
	NOTHING_TO_READ,
	type SegmentVerdict,
} from "#/kernel/search/verification";
import { RESULT_MAX, RESULT_PAGE } from "#/kernel/search/weights";
import type { PersonCard } from "#/platform/db/schema";
import { CLAIMS, INTERN_ONLY, JUDGED_SPEC, LED } from "./conditions";

type SampleExperience = PersonDetail["timeline"][number] & {
	personId: string;
};

const HOME = "某某科技";

export const PEOPLE: PersonCard[] = [
	{
		personId: "T0101",
		empId: "T0101",
		talentType: "在职员工",
		recentCompany: "",
		touchIntent: "",
		lastTouchedAt: null,
		nextFollowUpAt: null,
		ownerProtected: false,
		ownerId: null,
		ownerName: "",
		recentTitle: "",
		name: "Talent 0101",
		curDept: "推荐算法部",
		curDeptPath: "示例科技>技术中心>推荐算法部",
		curTitle: "高级算法工程师",
		curSeqL1: "技术",
		curSeqL2: "算法",
		curSeqL3: "推荐",
		curLevel: "L7",
		curLevelBand: "L7",
		curLevelRank: 7,
		hireDate: "2019-07-01",
		educationLevel: "硕士",
		educationRank: 4,
		school: "学校 A",
		major: "计算机科学与技术",
		graduationYear: 2019,
		schoolTier: "985",
		overseasEducated: false,
		recruitment: "社招",
	},
	{
		personId: "T0102",
		empId: "T0102",
		talentType: "在职员工",
		recentCompany: "",
		touchIntent: "",
		lastTouchedAt: null,
		nextFollowUpAt: null,
		ownerProtected: false,
		ownerId: null,
		ownerName: "",
		recentTitle: "",
		name: "Talent 0102",
		curDept: "搜索推荐部",
		curDeptPath: "示例科技>技术中心>搜索推荐部",
		curTitle: "推荐系统工程师",
		curSeqL1: "技术",
		curSeqL2: "算法",
		curSeqL3: "推荐",
		curLevel: "L6",
		curLevelBand: "L6",
		curLevelRank: 6,
		hireDate: "2020-03-02",
		educationLevel: "本科",
		educationRank: 3,
		school: "学校 B",
		major: "软件工程",
		graduationYear: 2016,
		schoolTier: "211",
		overseasEducated: false,
		recruitment: "社招",
	},
	{
		personId: "T0103",
		empId: "T0103",
		talentType: "在职员工",
		recentCompany: "",
		touchIntent: "",
		lastTouchedAt: null,
		nextFollowUpAt: null,
		ownerProtected: false,
		ownerId: null,
		ownerName: "",
		recentTitle: "",
		name: "Talent 0103",
		curDept: "推荐平台部",
		curDeptPath: "示例科技>技术中心>推荐平台部",
		curTitle: "技术经理",
		curSeqL1: "技术",
		curSeqL2: "后端开发",
		curSeqL3: "",
		curLevel: "L7",
		curLevelBand: "L7",
		curLevelRank: 7,
		hireDate: "2018-04-09",
		educationLevel: "硕士",
		educationRank: 4,
		school: "学校 C",
		major: "计算机科学",
		graduationYear: 2013,
		schoolTier: "QS100",
		overseasEducated: true,
		recruitment: "社招",
	},
	{
		personId: "T0104",
		empId: "T0104",
		talentType: "在职员工",
		recentCompany: "",
		touchIntent: "",
		lastTouchedAt: null,
		nextFollowUpAt: null,
		ownerProtected: false,
		ownerId: null,
		ownerName: "",
		recentTitle: "",
		name: "Talent 0104",
		curDept: "内容理解部",
		curDeptPath: "示例科技>技术中心>内容理解部",
		curTitle: "算法工程师",
		curSeqL1: "技术",
		curSeqL2: "算法",
		curSeqL3: "",
		curLevel: "L6",
		curLevelBand: "L6",
		curLevelRank: 6,
		hireDate: "2023-02-13",
		educationLevel: "博士",
		educationRank: 5,
		school: "学校 A",
		major: "计算机科学与技术",
		graduationYear: 2019,
		schoolTier: "985",
		overseasEducated: false,
		recruitment: "社招",
	},
	{
		personId: "T0105",
		empId: "T0105",
		talentType: "在职员工",
		recentCompany: "",
		touchIntent: "",
		lastTouchedAt: null,
		nextFollowUpAt: null,
		ownerProtected: false,
		ownerId: null,
		ownerName: "",
		recentTitle: "",
		name: "Talent 0105",
		curDept: "用户增长部",
		curDeptPath: "示例科技>技术中心>用户增长部",
		curTitle: "数据分析师",
		curSeqL1: "技术",
		curSeqL2: "数据分析",
		curSeqL3: "",
		curLevel: "L5",
		curLevelBand: "L5 及以下",
		curLevelRank: 5,
		hireDate: "2022-07-04",
		educationLevel: "本科",
		educationRank: 3,
		school: "学校 D",
		major: "统计学",
		graduationYear: 2019,
		schoolTier: "普通高校",
		overseasEducated: false,
		recruitment: "校招",
	},
	{
		personId: "T0106",
		empId: "T0106",
		talentType: "在职员工",
		recentCompany: "",
		touchIntent: "",
		lastTouchedAt: null,
		nextFollowUpAt: null,
		ownerProtected: false,
		ownerId: null,
		ownerName: "",
		recentTitle: "",
		name: "Talent 0106",
		curDept: "广告算法部",
		curDeptPath: "示例科技>技术中心>广告算法部",
		curTitle: "算法专家",
		curSeqL1: "技术",
		curSeqL2: "算法",
		curSeqL3: "广告",
		curLevel: "L8",
		curLevelBand: "L8 及以上",
		curLevelRank: 8,
		hireDate: "2024-05-20",
		educationLevel: "硕士",
		educationRank: 4,
		school: "学校 B",
		major: "软件工程",
		graduationYear: 2016,
		schoolTier: "211",
		overseasEducated: false,
		recruitment: "社招",
	},
];

const SKILLS: Record<number, SampleExperience["skills"]> = {
	101: [
		{ text: "团队管理", engagement: "主导" },
		{ text: "推荐系统", engagement: "做过" },
	],
	102: [{ text: "推荐系统", engagement: "做过" }],
	202: [{ text: "推荐系统", engagement: "做过" }],
	302: [{ text: "推荐系统", engagement: "主导" }],
	303: [{ text: "团队管理", engagement: "做过" }],
	401: [{ text: "推荐系统", engagement: "提到" }],
	602: [
		{ text: "推荐系统", engagement: "主导" },
		{ text: "团队管理", engagement: "做过" },
	],
};

function internal(
	row: Pick<
		SampleExperience,
		| "id"
		| "personId"
		| "startDate"
		| "endDate"
		| "department"
		| "title"
		| "seqL1"
		| "seqL2"
		| "seqL3"
		| "level"
		| "months"
	> & { center?: string },
): SampleExperience {
	const { center = "技术中心", ...rest } = row;
	return {
		...rest,
		kind: "internal",
		experienceType: "work",
		company: "",
		departmentPath: `${HOME}/${center}/${row.department}`,
		companyMeta: null,
		mainIndustries: [],
		seqInferredL1: "",
		seqInferredL2: "",
		description: "",
		skills: SKILLS[row.id] ?? [],
	};
}

function external(
	row: Pick<
		SampleExperience,
		| "id"
		| "personId"
		| "startDate"
		| "endDate"
		| "company"
		| "title"
		| "description"
		| "months"
		| "seqInferredL1"
		| "seqInferredL2"
	> & { tag: string; industry?: string },
): SampleExperience {
	const { tag, industry = "软件/IT", ...rest } = row;
	return {
		...rest,
		kind: "external",
		experienceType: "work",
		department: "",
		departmentPath: "",
		companyMeta: { company_tag: tag, nature: "民营" },
		mainIndustries: [industry],
		seqL1: "",
		seqL2: "",
		seqL3: "",
		level: "",
		skills: SKILLS[row.id] ?? [],
	};
}

export const EXPERIENCES: SampleExperience[] = [
	external({
		id: 101,
		personId: "T0101",
		startDate: "2015-07-01",
		endDate: "2019-06-30",
		company: "某甲科技",
		title: "算法工程师",
		description:
			"负责信息流推荐系统的召回与排序，从零搭建实时特征管线；后期带 4 人算法小组，负责新人培养。",
		months: 48,
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		tag: "大厂",
	}),
	internal({
		id: 102,
		personId: "T0101",
		startDate: "2019-07-01",
		endDate: "2021-03-31",
		department: "推荐算法部",
		title: "算法工程师",
		seqL1: "技术",
		seqL2: "算法",
		seqL3: "推荐",
		level: "L6",
		months: 21,
	}),
	internal({
		id: 103,
		personId: "T0101",
		startDate: "2021-04-01",
		endDate: null,
		department: "推荐算法部",
		title: "高级算法工程师",
		seqL1: "技术",
		seqL2: "算法",
		seqL3: "推荐",
		level: "L7",
		months: 65,
	}),
	external({
		id: 201,
		personId: "T0102",
		startDate: "2016-03-01",
		endDate: "2020-02-29",
		company: "某乙网络",
		title: "后端开发工程师",
		description: "负责商品详情页服务端开发，参与过推荐接口的性能优化。",
		months: 48,
		seqInferredL1: "技术",
		seqInferredL2: "后端开发",
		tag: "大厂",
	}),
	internal({
		id: 202,
		personId: "T0102",
		startDate: "2020-03-02",
		endDate: null,
		department: "搜索推荐部",
		title: "推荐系统工程师",
		seqL1: "技术",
		seqL2: "算法",
		seqL3: "推荐",
		level: "L6",
		months: 78,
	}),
	external({
		id: 301,
		personId: "T0103",
		startDate: "2013-07-01",
		endDate: "2018-03-31",
		company: "某丙数据",
		title: "研发组长",
		description: "带 6 人研发小组，负责数据平台的调度与存储。",
		months: 57,
		seqInferredL1: "技术",
		seqInferredL2: "后端开发",
		tag: "中型",
		industry: "企业服务",
	}),
	internal({
		id: 302,
		personId: "T0103",
		startDate: "2018-04-09",
		endDate: "2022-12-31",
		department: "推荐平台部",
		title: "高级后端开发工程师",
		seqL1: "技术",
		seqL2: "后端开发",
		seqL3: "",
		level: "L6",
		months: 57,
	}),
	internal({
		id: 303,
		personId: "T0103",
		startDate: "2023-01-01",
		endDate: null,
		department: "推荐平台部",
		title: "技术经理",
		seqL1: "技术",
		seqL2: "后端开发",
		seqL3: "",
		level: "L7",
		months: 45,
	}),
	external({
		id: 401,
		personId: "T0104",
		startDate: "2017-07-01",
		endDate: "2023-01-31",
		company: "某丁智能",
		title: "算法研究员",
		description:
			"研究短视频推荐的多目标排序，负责排序策略上线与效果评估；指导两名实习生。",
		months: 67,
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		tag: "大厂",
		industry: "人工智能",
	}),
	internal({
		id: 402,
		personId: "T0104",
		startDate: "2023-02-13",
		endDate: null,
		department: "内容理解部",
		title: "算法工程师",
		seqL1: "技术",
		seqL2: "算法",
		seqL3: "",
		level: "L6",
		months: 44,
	}),
	external({
		id: 501,
		personId: "T0105",
		startDate: "2019-07-01",
		endDate: "2022-06-30",
		company: "某戊电商",
		title: "数据分析师",
		description: "为首页推荐位做过 A/B 实验分析，写过推荐效果的日报。",
		months: 36,
		seqInferredL1: "技术",
		seqInferredL2: "数据分析",
		tag: "中型",
		industry: "电商",
	}),
	internal({
		id: 502,
		personId: "T0105",
		startDate: "2022-07-04",
		endDate: null,
		department: "用户增长部",
		title: "数据分析师",
		center: "增长中心",
		seqL1: "技术",
		seqL2: "数据分析",
		seqL3: "",
		level: "L5",
		months: 51,
	}),
	external({
		id: 601,
		personId: "T0106",
		startDate: "2012-07-01",
		endDate: "2017-12-31",
		company: "某己科技",
		title: "算法工程师",
		description: "负责搜索广告的点击率预估。",
		months: 66,
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		tag: "大厂",
	}),
	external({
		id: 602,
		personId: "T0106",
		startDate: "2018-01-01",
		endDate: "2024-04-30",
		company: "某甲科技",
		title: "推荐算法负责人",
		description:
			"负责电商推荐算法团队，管理 12 人；主导推荐系统从离线到实时的改造。",
		months: 76,
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		tag: "大厂",
	}),
	internal({
		id: 603,
		personId: "T0106",
		startDate: "2024-05-20",
		endDate: null,
		department: "广告算法部",
		title: "算法专家",
		seqL1: "技术",
		seqL2: "算法",
		seqL3: "广告",
		level: "L8",
		months: 29,
	}),
];

export function experiencesOf(personId: string): SampleExperience[] {
	return EXPERIENCES.filter((x) => x.personId === personId);
}

export function evidenceOn(
	x: SampleExperience,
	over: Pick<Evidence, "route"> & Partial<Evidence>,
): Evidence {
	const seq =
		x.kind === "internal"
			? [x.seqL1, x.seqL2, x.seqL3]
			: [x.seqInferredL1, x.seqInferredL2];
	return {
		experienceId: x.id,
		conditionId: CLAIMS[over.claim ?? 0]?.id ?? "",
		verdict: null,
		matchScore: null,
		quote: null,
		reason: null,
		kind: x.kind,
		claim: 0,
		phrase: null,
		engagement: null,
		startDate: x.startDate,
		endDate: x.endDate,
		company: x.company,
		department: x.department,
		departmentPath: x.departmentPath,
		title: x.title,
		seq: seq.filter(Boolean).join(" · "),
		...over,
	};
}

export function experience(id: number): SampleExperience {
	const x = EXPERIENCES.find((row) => row.id === id);
	if (!x) throw new Error(`样例里没有经历段 ${id}`);
	return x;
}

export const RESULTS: RankedResult[] = [
	{
		person: PEOPLE[0] as PersonCard,
		verification: {
			personId: (PEOPLE[0] as PersonCard).personId,
			status: "fit",
			claims: [],
		},
		depth: 86,
		evidence: [
			evidenceOn(experience(103), {
				route: "role",
			}),
			evidenceOn(experience(102), {
				route: "role",
			}),
			evidenceOn(experience(101), {
				claim: 1,
				route: "skill",
				phrase: "算法团队管理",
				engagement: "主导",
			}),
		],
		basis: [
			{
				months: 86,
				endDate: null,
				segments: 2,
			},
			{
				months: 48,
				endDate: "2019-06-30",
				segments: 1,
			},
		],
	},
	{
		person: PEOPLE[1] as PersonCard,
		verification: {
			personId: (PEOPLE[1] as PersonCard).personId,
			status: "fit",
			claims: [],
		},
		depth: 78,
		evidence: [
			evidenceOn(experience(202), {
				route: "role",
			}),
		],
		basis: [
			{
				months: 78,
				endDate: null,
				segments: 1,
			},
			null,
		],
	},
	{
		person: PEOPLE[2] as PersonCard,
		verification: {
			personId: (PEOPLE[2] as PersonCard).personId,
			status: "fit",
			claims: [],
		},
		depth: 102,
		evidence: [
			evidenceOn(experience(303), {
				route: "role",
			}),
			evidenceOn(experience(302), {
				route: "role",
			}),
			evidenceOn(experience(303), {
				claim: 1,
				route: "role",
			}),
		],
		basis: [
			{
				months: 102,
				endDate: null,
				segments: 2,
			},
			{
				months: 45,
				endDate: null,
				segments: 1,
			},
		],
	},
	{
		person: PEOPLE[5] as PersonCard,
		verification: {
			personId: (PEOPLE[5] as PersonCard).personId,
			status: "fit",
			claims: [],
		},
		depth: 76,
		evidence: [
			evidenceOn(experience(602), {
				route: "skill",
				phrase: "推荐算法",
			}),
			evidenceOn(experience(602), {
				claim: 1,
				route: "skill",
				phrase: "算法团队管理",
				engagement: "主导",
			}),
		],
		basis: [
			{
				months: 76,
				endDate: "2024-04-30",
				segments: 1,
			},
			{
				months: 76,
				endDate: "2024-04-30",
				segments: 1,
			},
		],
	},
	{
		person: PEOPLE[3] as PersonCard,
		verification: {
			personId: (PEOPLE[3] as PersonCard).personId,
			status: "fit",
			claims: [],
		},
		depth: 67,
		evidence: [
			evidenceOn(experience(401), {
				route: "skill",
				phrase: "短视频推荐多目标排序",
				engagement: "做过",
			}),
		],
		basis: [
			{
				months: 67,
				endDate: "2023-01-31",
				segments: 1,
			},
			null,
		],
	},
	{
		person: PEOPLE[4] as PersonCard,
		verification: {
			personId: (PEOPLE[4] as PersonCard).personId,
			status: "fit",
			claims: [],
		},
		depth: 36,
		evidence: [evidenceOn(experience(501), { route: "description" })],
		basis: [
			{
				months: 36,
				endDate: "2022-06-30",
				segments: 1,
			},
			null,
		],
	},
];

export function resultOf(personId: string): RankedResult | null {
	return RESULTS.find((r) => r.person.personId === personId) ?? null;
}

export function evidenceOf(personId: string): Evidence[] {
	return resultOf(personId)?.evidence ?? [];
}

const FACTS: PopulationFact[] = EXPERIENCES.map((x) => {
	const person = PEOPLE.find((row) => row.personId === x.personId);
	if (!person) throw new Error(`样例里没有 ${x.personId}`);
	return {
		personId: x.personId,
		months: x.months,
		seqL1: x.seqL1 || x.seqInferredL1,
		seqL2: x.seqL2 || x.seqInferredL2,
		kind: x.kind,
		experienceType: x.experienceType,
		companyTag: x.companyMeta?.company_tag ?? null,
		mainIndustries: x.mainIndustries,
		skills: x.skills.map((skill) => skill.text),
		level: person.curLevelBand,
		levelRank: person.curLevelRank,
		recruitment: person.recruitment,
		education: person.educationLevel,
		educationRank: person.educationRank,
		schoolTier: person.schoolTier,
		overseas: overseasValue(person.overseasEducated),
	};
});

export const FACETS: Facets = facetsOf(
	{ facts: [], population: FACTS, preferred: [], vetoes: new Map() },
	[],
	{},
	ALL_MODULES,
);

export const TWO_PAGES = 2 * RESULT_PAGE;

export const OVER_LIMIT = 2 * RESULT_MAX;

/** 两支实现相同，用于分别收窄 SearchOutcome 联合类型。 */
export function firstOf(
	outcome: SearchOutcome,
	count: number,
	total = outcome.total,
): SearchOutcome {
	return outcome.order === "evidence"
		? { ...outcome, results: outcome.results.slice(0, count), total }
		: { ...outcome, results: outcome.results.slice(0, count), total };
}

export const OUTCOME: SearchOutcome = {
	order: "evidence",
	verifiable: false,
	claims: CLAIMS,
	results: RESULTS,
	facets: FACETS,
	total: RESULTS.length,
	...NOTHING_TO_READ,
	empty: null,
};

function judgedRow(
	personId: string,
	experienceId: number,
	led: SegmentVerdict,
	interned?: SegmentVerdict,
): RankedResult {
	const person = PEOPLE.find((row) => row.personId === personId);
	if (!person) throw new Error(`样例里没有 ${personId}`);
	const x = experience(experienceId);
	return {
		person,
		verification: aggregatePersonVerification(personId, [
			{
				conditionId: LED.id,
				mode: LED.mode,
				segments: [{ experienceId, result: led }],
			},
			{
				conditionId: INTERN_ONLY.id,
				mode: INTERN_ONLY.mode,
				segments: interned ? [{ experienceId, result: interned }] : [],
			},
		]),
		depth: x.months,
		evidence: [
			evidenceOn(x, {
				conditionId: LED.id,
				route: "role",
				verdict: led.verdict,
				matchScore: led.score,
				quote: led.quote,
				reason: led.reason,
			}),
		],
		basis: [{ months: x.months, endDate: x.endDate, segments: 1 }],
	};
}

const JUDGED_ROWS = [
	judgedRow("T0106", 602, {
		verdict: "fit",
		score: 95,
		quote: "主导推荐系统从离线到实时的改造",
		reason: "带队主导推荐系统改造",
	}),
	judgedRow(
		"T0101",
		101,
		{
			verdict: "fit",
			score: 85,
			quote: "从零搭建实时特征管线",
			reason: "独立负责召回与排序",
		},
		{
			verdict: "borderline",
			score: 40,
			quote: null,
			reason: "起始阶段是否为实习没有写明",
		},
	),
	judgedRow("T0104", 401, {
		verdict: "borderline",
		score: 60,
		quote: "负责排序策略上线与效果评估",
		reason: "负责排序环节，是否主导整体不明",
	}),
];

/** 名单只列确认留下的人；还有人没看，也有人不符。 */
export const JUDGED_OUTCOME: SearchOutcome = {
	order: "evidence",
	verifiable: true,
	claims: rolesOf(JUDGED_SPEC).claims,
	results: JUDGED_ROWS,
	facets: FACETS,
	total: JUDGED_ROWS.length,
	excluded: 141,
	unread: 326,
	remaining: 326,
	frontier: 150,
	frontierUnread: 6,
	empty: null,
};

export const PEOPLE_OUTCOME: SearchOutcome = {
	order: "person",
	claims: [],
	results: RESULTS.map((r) => ({ person: r.person })),
	facets: FACETS,
	total: RESULTS.length,
	empty: null,
};

export const EMPTY_OUTCOME: SearchOutcome = {
	order: "evidence",
	verifiable: false,
	claims: CLAIMS,
	results: [],
	facets: emptyFacets(),
	total: 0,
	...NOTHING_TO_READ,
	empty: { kind: "unmet", nobody: [] },
};
