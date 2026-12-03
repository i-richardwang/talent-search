import type { ListVisibility, MemberStage } from "#/lib/sourcing-list";
import type { TurnNotes } from "#/search/intent";
import type { QueryCondition } from "#/search/query";
import type { SearchSpec } from "#/search/spec";
import type { AccountKey } from "./scenarios";

const llm: QueryCondition = {
	id: "llm",
	label: "做过大模型推理或推荐系统核心研发",
	mode: "must",
	from: "experience",
	where: "true",
	seek: {
		patterns: ["推荐", "大模型", "推理", "搜索算法", "召回", "排序"],
		criterion:
			"主导或核心参与大模型推理、推荐系统或搜索排序的算法与架构开发。纯实习、只接入输出的前端开发不算。",
	},
};

type Round = { say: string; conditions: QueryCondition[]; notes?: TurnNotes };
type Search = {
	key: string;
	owner: AccountKey;
	minutesAgo: number;
} & (
	| { keywords: Extract<SearchSpec, { conditions: unknown }> }
	| {
			rounds: [Round, ...Round[]];
			scores?: Record<string, number>;
			pending?: string[];
	  }
);

export const searches: Search[] = [
	{
		key: "llm",
		owner: "admin",
		minutesAgo: 180,
		rounds: [
			{
				say: "找做过大模型推理或者推荐系统核心研发的人，内外都看",
				conditions: [llm],
			},
			{
				say: "算法序列或者有重点科技公司经历的人优先",
				conditions: [
					llm,
					{
						id: "llm-priority",
						label: "算法序列或重点科技公司经历",
						mode: "boost",
						from: "experience",
						where:
							"e.seq_l2 = :seq or e.company_name in ('云枢智能', '星澜科技', '甲辰科技', '乙未网络')",
						params: { seq: "算法" },
					},
				],
			},
		],
		scores: {
			周明远: 96,
			沈清禾: 93,
			顾延林: 90,
			梁景行: 89,
			E1008: 88,
			E1003: 85,
			E1026: 78,
			E1027: 77,
			E1028: 76,
		},
		pending: ["杜启明", "戚博涵"],
	},
	{
		key: "campus-ai",
		owner: "admin",
		minutesAgo: 120,
		rounds: [
			{
				say: "找 25 或 26 届校招硕博、本科 985、做过大模型或推荐算法实习或科研项目的候选人",
				conditions: [
					{
						id: "campus-edu",
						label: "25/26 届校招硕博，本科 985",
						mode: "must",
						from: "person",
						where:
							"p.recruitment = :rec and p.education in (:master, :doctor) and p.graduation_year in (2025, 2026) and exists (select 1 from education ed where ed.person_id = p.person_id and ed.education = :bachelor and ed.school_tier = :tier)",
						params: {
							rec: "校招",
							master: "硕士",
							doctor: "博士",
							bachelor: "本科",
							tier: "985",
						},
					},
					{
						id: "campus-exp",
						label: "做过大模型或推荐算法实习或项目",
						mode: "must",
						from: "experience",
						where: "e.experience_type in ('internship', 'project')",
						seek: {
							patterns: ["大模型", "推理", "推荐", "召回", "排序"],
							criterion:
								"在实习或独立科研/开源项目中参与大模型训练推理或推荐算法研发。",
						},
					},
				],
			},
		],
		scores: { 方叙白: 95, 叶知微: 92 },
	},
	{
		key: "interview-recall",
		owner: "admin",
		minutesAgo: 95,
		rounds: [
			{
				say: "复捞历史面试通过但因 HC 冻结或 Offer 拒接未入职的算法序列候选人",
				conditions: [
					{
						id: "interview-passed-unjoined",
						label: "算法序列面试通过，因 HC 冻结或拒接 Offer 未入职",
						mode: "must",
						from: "person",
						where:
							"exists (select 1 from interview iv where iv.person_id = p.person_id and iv.job_seq_l2 = :seq and iv.outcome = :outcome and iv.outcome_reason in (:freeze, :decline))",
						params: {
							seq: "算法",
							outcome: "通过未入职",
							freeze: "HC冻结",
							decline: "Offer拒接",
						},
					},
				],
			},
		],
	},
	{
		key: "delivery",
		owner: "admin",
		minutesAgo: 80,
		rounds: [
			{
				say: "找外卖或即时配送行业出来的增长运营或商业化产品专家",
				conditions: [
					{
						id: "delivery-industry",
						label: "有外卖或即时配送行业经历",
						mode: "must",
						from: "experience",
						where:
							"e.kind = 'external' and e.industries && array[:food, :delivery]::text[]",
						params: { food: "外卖", delivery: "即时配送" },
					},
					{
						id: "delivery-growth",
						label: "做过增长运营或商业化产品",
						mode: "must",
						from: "experience",
						where: "e.kind = 'external'",
						seek: {
							patterns: ["增长", "商业化", "商家", "运营", "产品", "广告"],
							criterion:
								"在外部公司做过商家增长、用户增长、商业化变现或履约产品，有明确的业务职责。",
						},
					},
				],
				notes: {
					says: "这里也可以按主营行业查找，要收窄到主营外卖的公司吗？",
					choices: {
						current: "涉足外卖或即时配送",
						others: [{ label: "只看主营外卖的公司" }],
					},
				},
			},
		],
		scores: { 许知遥: 95, 宋闻溪: 91 },
	},
	{
		key: "overseas",
		owner: "admin",
		minutesAgo: 35,
		rounds: [
			{
				say: "找历史联系里说考虑海外或新加坡机会、开放可聊或积极看机会的外部候选人",
				conditions: [
					{
						id: "overseas-touch",
						label: "联系时提过海外机会且愿意了解岗位",
						mode: "must",
						from: "person",
						where:
							"p.talent_type = :type and exists (select 1 from touch t where t.person_id = p.person_id and (t.notes ilike :overseas or t.notes ilike :sg) and t.intent in (:active, :open))",
						params: {
							type: "外部候选人",
							overseas: "%海外%",
							sg: "%新加坡%",
							active: "积极看机会",
							open: "开放可聊",
						},
					},
				],
				notes: {
					says: "按同一次联系中的备注和当时的求职意向筛选。",
					choices: null,
				},
			},
		],
	},
	{
		key: "spark",
		owner: "admin",
		minutesAgo: 20,
		keywords: {
			conditions: [{ about: "experience", what: ["Spark"], mode: "must" }],
		},
	},
	{
		key: "cloud",
		owner: "hrbp_recruiter",
		minutesAgo: 45,
		rounds: [
			{
				say: "找熟悉 Go 或 Kubernetes 的高并发后端架构师",
				conditions: [
					{
						id: "cloud-development",
						label: "做过 Go 后端或 Kubernetes 平台研发",
						mode: "must",
						from: "experience",
						where: "true",
						seek: {
							patterns: ["Go", "Kubernetes", "K8s"],
							criterion:
								"负责过基于 Go 或 Kubernetes 的高并发后端或云原生平台研发。",
						},
					},
				],
			},
		],
		scores: { 林沐辰: 94, 唐亦辰: 90, 余晨曦: 87 },
	},
	{
		key: "biz-recommendation",
		owner: "biz_lead",
		minutesAgo: 65,
		keywords: {
			conditions: [{ about: "experience", what: ["推荐系统"], mode: "must" }],
		},
	},
	{
		key: "performance",
		owner: "coe_analyst",
		minutesAgo: 30,
		rounds: [
			{
				say: "找 2024 年以来拿过至少两次 A 或以上绩效的在职员工",
				conditions: [
					{
						id: "performance-record",
						label: "2024 年以来至少两次 A 或以上",
						mode: "must",
						from: "person",
						where:
							"p.talent_type = :type and (select count(*) from rating r where r.person_id = p.person_id and r.stream = :stream and r.value_rank >= :rank and r.period_end >= :since::date) >= 2",
						params: {
							type: "在职员工",
							stream: "perf",
							rank: 4,
							since: "2024-01-01",
						},
					},
				],
			},
		],
	},
];

export const personOwners: {
	person: string;
	owner: "admin" | "hrbp_recruiter";
	assignedDaysAgo?: number;
}[] = [
	// 周明远最近由 admin 跟进复试，处于 14 天活跃保护期内，演示同事防撞单提醒
	{ person: "周明远", owner: "admin" },
	// 梁景行为批量导入复捞人选，尚未登记联系，由 hrbp_recruiter 近期主动认领跟进
	{ person: "梁景行", owner: "hrbp_recruiter" },
	// 杜启明为 30 天前分配且无近期联系的历史跟进归属，演示超保护期中性展示与直接接管
	{ person: "杜启明", owner: "admin", assignedDaysAgo: 30 },
];

export const lists: {
	owner: AccountKey;
	name: string;
	brief: string;
	search?: string;
	visibility?: ListVisibility;
	orgPath?: string;
	members: Record<string, string>;
	stages?: Record<string, MemberStage>;
	archived?: boolean;
}[] = [
	{
		owner: "admin",
		name: "大模型与推荐算法 Tech Lead",
		search: "llm",
		brief: "技术中心核心算法岗位，重点考察千卡推理或大流量精排实战，内外兼顾。",
		members: {
			周明远: "一面通过，待确认复试时间。",
			沈清禾: "博士背景扎实，年终奖后 3 月回访。",
			顾延林: "",
			E1008: "内部搜索算法专家，作为内部调配备选。",
			E1003: "",
		},
		stages: {
			周明远: "已推荐",
			沈清禾: "跟进中",
			顾延林: "跟进中",
		},
	},
	{
		owner: "hrbp_recruiter",
		visibility: "org",
		orgPath: "示例科技>技术中心",
		name: "IBG 算法核心岗位联合寻访",
		brief:
			"技术中心大模型与推荐算法核心岗位联合寻访，跨 HRBP 与业务负责人协同评估并推进核心候选人短名单。",
		members: {
			杜启明: "待评估多模态图文召回与排序深度。",
			方叙白: "校招历史面评高分，HC 恢复后优先联系复捞。",
			梁景行: "已确认年终奖后换工作窗口，同步推荐与推理融合岗位职责。",
			周明远: "技术一面反馈优秀，待约技术中心负责人终面。",
			E1008: "已确认内部活水转岗至大模型基础设施组。",
			沈清禾: "预计年终奖发放后 3 月再启动下一轮沟通。",
			E1003: "内部推荐算法骨干，作为平行评估备选。",
		},
		stages: {
			杜启明: "待评估",
			方叙白: "跟进中",
			梁景行: "跟进中",
			周明远: "已推荐",
			E1008: "已推荐",
			沈清禾: "暂不考虑",
			E1003: "待评估",
		},
	},
	{
		owner: "admin",
		name: "外卖与本地生活增长负责人",
		search: "delivery",
		brief: "寻访有外卖商家增长或广告商业化经验的负责人。",
		members: {
			许知遥: "带过商家运营团队，已约业务负责人交流。",
			宋闻溪: "",
			E1014: "",
		},
		stages: {
			许知遥: "跟进中",
			宋闻溪: "跟进中",
		},
	},
	{
		owner: "admin",
		name: "新加坡与海外技术中心储备",
		search: "overseas",
		brief: "优先联系表达过海外意向的研发与产品人选。",
		members: { 余晨曦: "在新加坡，熟悉国际交易链路。", 林沐辰: "", 裴若兰: "" },
	},
	{
		owner: "admin",
		name: "内部高潜技术骨干盘点",
		brief: "盘点技术中心与数据平台核心员工。",
		members: {
			E1001: "",
			E1016: "",
			E1021: "2024 年以来两次 A，关注后续发展。",
		},
	},
	{
		owner: "admin",
		name: "商业化产品专家寻访",
		archived: true,
		brief: "岗位已完成招聘，保留沟通记录供复盘。",
		members: { 宋闻溪: "", E1004: "" },
	},
	{
		owner: "hrbp_recruiter",
		name: "技术中心云原生架构师寻访",
		search: "cloud",
		brief: "平台技术部新岗位，关注有多租户容器平台经验的人选。",
		members: { 林沐辰: "", 唐亦辰: "等待回访确认技术方向。", E1001: "" },
	},
	{
		owner: "biz_lead",
		name: "技术中心面试复核名单",
		search: "biz-recommendation",
		brief: "整理重点面试人选。",
		members: { 周明远: "", E1008: "" },
	},
	{
		owner: "coe_analyst",
		name: "高绩效技术骨干盘点",
		search: "performance",
		brief: "从内部员工的按期绩效记录挑选人选。",
		members: { E1021: "", E1008: "", E1014: "" },
	},
];
