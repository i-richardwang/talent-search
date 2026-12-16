import type { TouchEntry } from "#/capabilities/pool/person-touches";
import type { ResumeSource } from "#/capabilities/pool/resume-files";
import type {
	EducationEntry,
	InterviewEntry,
	PersonDetail,
	PersonOwnerSummary,
} from "#/capabilities/search/result";
import type { PersonListData } from "#/capabilities/sourcing/lists";
import type { PersonData } from "#/components/person-detail";
import type { PersonCard } from "#/platform/db/schema";
import { experiencesOf, PEOPLE } from "./people";

export const SAMPLE_TODAY = "2026-12-03";

export const SAMPLE_EXTERNAL_PERSON: PersonDetail["person"] = {
	personId: "ext-sample-01",
	empId: null,
	talentType: "外部候选人",
	touchIntent: "开放可聊",
	lastTouchedAt: "2026-11-18",
	nextFollowUpAt: "2026-12-20",
	recentCompany: "示例云科技",
	recentTitle: "资深推荐算法工程师",
	name: "林示例",
	curDept: "",
	curTitle: "",
	curSeqL1: "",
	curSeqL2: "",
	curSeqL3: "",
	curLevel: "",
	hireDate: null,
	recruitment: "社招",
};

const EXTERNAL_EDUCATIONS: EducationEntry[] = [
	{
		school: "示例大学",
		major: "计算机科学与技术",
		educationLevel: "硕士",
		schoolTier: "",
		overseasEducated: null,
		startDate: null,
		endDate: null,
		graduationYear: 2020,
	},
];

export const SAMPLE_SOURCES: ResumeSource[] = [
	{
		id: "src-sample-2",
		source_kind: "pdf_resume",
		has_file: true,
		filename: "林示例-2026最新版.pdf",
		visibility: "public",
		org_path: null,
		day: "2026-11-18",
		contacts: {
			phone: "13800000001",
			email: "sample@example.invalid",
			wechat: "lin_sample",
		},
		periods: [
			{
				company: "示例云科技",
				title: "资深推荐算法工程师",
				start: "2023-04",
				end: "至今",
			},
			{
				company: "示例数据公司",
				title: "算法工程师",
				start: "2020-07",
				end: "2023-03",
			},
		],
		can_remove: true,
		latest: true,
	},
	{
		id: "src-sample-1",
		source_kind: "pdf_resume",
		has_file: true,
		filename: "林示例-简历.pdf",
		visibility: "org",
		org_path: "示例科技>技术中心",
		day: "2025-03-02",
		contacts: { phone: "13800000001", email: "", wechat: "" },
		periods: [
			{
				company: "示例云科技",
				title: "推荐算法工程师",
				start: "2023-04",
				end: "至今",
			},
		],
		can_remove: false,
		latest: true,
	},
];

export const SAMPLE_INTERVIEWS: InterviewEntry[] = [
	{
		id: 501,
		recruitment: "社招",
		jobTitle: "资深推荐算法工程师",
		jobSeqL1: "技术",
		jobSeqL2: "算法",
		targetLevel: "P7",
		appliedAt: "2025-09-10",
		endedAt: "2025-10-12",
		outcome: "通过未入职",
		outcomeReason: "HC冻结",
		overallScore: "4.5 / 5",
		evaluationMissing: false,
		rounds: [
			{
				id: 601,
				roundNo: 1,
				roundName: "一面",
				interviewedAt: "2025-09-18",
				result: "通过",
				roundScore: "4.6 / 5",
				dimensionScores: { 推荐架构: 4.7, 代码实现: 4.4, 业务理解: 4.5 },
				comment: "精排多目标建模与在线推理优化经验扎实，能清晰拆解延迟瓶颈。",
				strengths: "线上调优方法论完整，工程落地与指标归因清晰。",
				weaknesses: "",
				risks: "需确认新团队算力资源与晋升通道预期。",
			},
		],
	},
	{
		id: 502,
		recruitment: "校招",
		jobTitle: "算法工程师",
		jobSeqL1: "技术",
		jobSeqL2: "算法",
		targetLevel: "P6",
		appliedAt: "2024-03-01",
		endedAt: "2024-03-10",
		outcome: "未面试",
		outcomeReason: "候选人暂缓",
		overallScore: "",
		evaluationMissing: true,
		rounds: [],
	},
];

export const SAMPLE_PERSON_LISTS: PersonListData = {
	members: [
		{
			id: "sample-list",
			name: "平台技术负责人",
			stage: "跟进中",
			note: "下次讨论岗位方向，先约业务负责人聊一次。",
			updatedByName: "演示管理员",
			visibility: "private",
			canRemove: true,
		},
		{
			id: "sample-shared",
			name: "IBG 算法核心岗位联合寻访",
			stage: "待评估",
			note: "",
			updatedByName: "",
			visibility: "org",
			canRemove: false,
		},
	],
	matches: [
		{
			listId: "sample-platform",
			listName: "平台算法负责人",
			turnId: "sample-platform-turn",
			status: "matched",
			labels: ["推荐算法"],
			inList: false,
		},
		{
			listId: "sample-list",
			listName: "平台技术负责人",
			turnId: "sample-tech-turn",
			status: "candidate",
			labels: ["技术管理"],
			inList: true,
		},
	],
};

export const SAMPLE_OWNER: PersonOwnerSummary = {
	id: "sample-admin",
	name: "演示管理员",
	activeProtection: true,
	claim: null,
	canTransfer: true,
	canRelease: true,
};

const NO_OWNER: PersonOwnerSummary = {
	id: null,
	name: "",
	activeProtection: false,
	claim: null,
	canTransfer: false,
	canRelease: false,
};

const EXTERNAL_TIMELINE: PersonDetail["timeline"] = [
	{
		id: 902,
		kind: "external",
		experienceType: "work",
		startDate: "2020-07-01",
		endDate: "2023-03-31",
		company: "示例数据公司",
		department: "",
		departmentPath: "",
		companyMeta: null,
		title: "算法工程师",
		seqL1: "",
		seqL2: "",
		seqL3: "",
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		level: "",
		description: "负责冷启动召回特征构建与离线评测体系建设。",
		months: 33,
		mainIndustries: ["企业服务"],
		skills: [],
	},
	{
		id: 901,
		kind: "external",
		experienceType: "work",
		startDate: "2023-04-01",
		endDate: null,
		company: "示例云科技",
		department: "",
		departmentPath: "",
		companyMeta: { company_tag: "大厂", nature: "民营" },
		title: "资深推荐算法工程师",
		seqL1: "",
		seqL2: "",
		seqL3: "",
		seqInferredL1: "技术",
		seqInferredL2: "算法",
		level: "",
		description:
			"负责内容分发精排与多目标融合建模，带领 4 人小组完成在线推理耗时优化 35%。",
		months: 44,
		mainIndustries: ["云计算"],
		skills: [
			{ text: "多目标融合", engagement: "主导" },
			{ text: "团队管理", engagement: "主导" },
			{ text: "精排", engagement: "做过" },
			{ text: "在线推理优化", engagement: "做过" },
		],
	},
];

function summaryEducation(person: PersonCard): EducationEntry[] {
	if (!person.school) return [];
	return [
		{
			school: person.school,
			major: person.major,
			educationLevel: person.educationLevel,
			schoolTier: person.schoolTier,
			overseasEducated: person.overseasEducated,
			startDate: null,
			endDate: null,
			graduationYear: person.graduationYear,
		},
	];
}

export function samplePerson(
	personId: string,
	touches: TouchEntry[] = [],
): PersonData | null {
	if (personId === SAMPLE_EXTERNAL_PERSON.personId)
		return {
			person: SAMPLE_EXTERNAL_PERSON,
			owner: SAMPLE_OWNER,
			educations: EXTERNAL_EDUCATIONS,
			interviews: SAMPLE_INTERVIEWS,
			timeline: EXTERNAL_TIMELINE,
			sources: SAMPLE_SOURCES,
			touches,
			lists: SAMPLE_PERSON_LISTS,
		};
	const person = PEOPLE.find((row) => row.personId === personId);
	if (!person) return null;
	return {
		person,
		owner: NO_OWNER,
		educations: summaryEducation(person),
		interviews: [],
		timeline: experiencesOf(personId),
		sources: [],
		touches: [],
		lists: { members: [], matches: [] },
	};
}
