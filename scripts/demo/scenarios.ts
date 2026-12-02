import type { Resume } from "#/ingestion/resume";
import type { Touch } from "#/ingestion/touch";
import type { Engagement } from "#/lib/engagement";
import type { ExperienceType } from "#/lib/experience";

export const DEMO_PASSWORD = "DemoPass2026!";
export const accounts = {
	admin: {
		name: "admin",
		role: "admin",
		orgs: ["示例科技"],
		poolAccess: "operate",
	},
	hrbp_recruiter: {
		name: "陈思琪（招聘HRBP）",
		role: "user",
		orgs: ["示例科技>技术中心", "示例科技>增长中心"],
		poolAccess: "operate",
	},
	biz_lead: {
		name: "顾明轩（业务只读）",
		role: "user",
		orgs: ["示例科技>技术中心"],
		poolAccess: "read",
	},
	coe_analyst: {
		name: "许嘉宁（COE纯内部）",
		role: "user",
		orgs: ["示例科技"],
		poolAccess: "none",
	},
} satisfies Record<
	string,
	{
		name: string;
		role: "admin" | "user";
		orgs: string[];
		poolAccess: "read" | "none" | "operate";
	}
>;
export type AccountKey = keyof typeof accounts;

export const auditView = {
	viewer: "admin",
	person: "周明远",
} satisfies { viewer: AccountKey; person: string };

export const orgPools = {
	tech: { name: "AI与核心技术储备池", org: "示例科技>技术中心" },
	product: { name: "产品与增长专家池", org: "示例科技>产品中心" },
};
export type PoolKey = "default" | keyof typeof orgPools;

const seq = {
	algorithm: ["技术", "算法"],
	backend: ["技术", "后端开发"],
	data: ["技术", "数据开发"],
	frontend: ["技术", "前端开发"],
	growth: ["运营", "用户运营"],
	content: ["运营", "内容运营"],
	channel: ["运营", "渠道运营"],
	product: ["产品", "产品设计"],
	research: ["产品", "用户研究"],
	analytics: ["商业分析", "数据科学"],
	marketing: ["市场", "品牌市场"],
	hr: ["职能", "人力资源"],
} as const;

type Reading = {
	sequence: (typeof seq)[keyof typeof seq];
	skills: { text: string; engagement: Engagement }[];
};

function reading(
	sequence: Reading["sequence"],
	skills: [string, Engagement][],
): Reading {
	return {
		sequence,
		skills: skills.map(([text, engagement]) => ({ text, engagement })),
	};
}

type Job = Resume["experiences"][number] & Reading;

function job(
	company: string,
	title: string,
	start: string,
	end: string,
	description: string,
	sequence: Job["sequence"],
	skills: [string, Engagement][],
): Job {
	return {
		company,
		title,
		start,
		end,
		description,
		...reading(sequence, skills),
	};
}

type Version = { daysAgo: number; jobs: Job[] };
type Candidate = {
	name: string;
	number: number;
	profile: [Resume["education"], string];
	recruitment?: string;
	pool: PoolKey;
	sharedWith?: PoolKey;
	uploader?: "admin" | "hrbp_recruiter";
	current: Version;
	previous?: Version;
};

type BatchEducation = {
	school: string;
	major: string;
	education: Resume["education"];
	schoolTier: string;
	overseas: boolean;
	start: string;
	end: string;
	graduationYear: number;
};

type BatchJob = {
	type: ExperienceType;
	company: string;
	title: string;
	start: string;
	end: string;
	description: string;
} & Reading;

type BatchCandidate = {
	candidateId: string;
	name: string;
	number: number;
	pool: PoolKey;
	recruitment: string;
	educations: BatchEducation[];
	jobs: BatchJob[];
};

const recommender = job(
	"星澜科技",
	"推荐系统高级工程师",
	"2019-07",
	"2023-02",
	"负责电商实时推荐系统的召回与精排，使用 Spark 构建特征流水线。",
	seq.algorithm,
	[
		["推荐系统", "做过"],
		["召回排序", "做过"],
		["Spark", "做过"],
	],
);
const growthManager = job(
	"星澜科技",
	"高级用户增长运营经理",
	"2018-03",
	"2021-03",
	"负责到店业务的会员增长实验，建立按城市跟踪留存的指标体系。",
	seq.growth,
	[["增长运营", "做过"]],
);

export const candidates: Candidate[] = [
	{
		name: "周明远",
		number: 1,
		profile: ["硕士", "启衡大学"],
		recruitment: "主动寻访",
		pool: "tech",
		sharedWith: "default",
		previous: {
			daysAgo: 95,
			jobs: [
				job(
					"云枢智能",
					"大模型推理工程师",
					"2023-03",
					"2024-08",
					"负责大语言模型推理性能调优，使用 CUDA 压缩显存占用。",
					seq.algorithm,
					[
						["大语言模型", "做过"],
						["推理加速", "做过"],
						["CUDA", "做过"],
					],
				),
				recommender,
			],
		},
		current: {
			daysAgo: 4,
			jobs: [
				job(
					"云枢智能",
					"资深大模型推理架构师",
					"2023-03",
					"至今",
					"主导千卡级大语言模型推理引擎架构和调度优化，使用 CUDA 和 vLLM 将吞吐提高 2.6 倍。",
					seq.algorithm,
					[
						["大语言模型", "主导"],
						["推理加速", "主导"],
						["CUDA", "做过"],
						["vLLM", "做过"],
					],
				),
				recommender,
			],
		},
	},
	{
		name: "沈清禾",
		number: 2,
		profile: ["博士", "明德大学"],
		recruitment: "主动寻访",
		pool: "tech",
		current: {
			daysAgo: 12,
			jobs: [
				job(
					"甲辰科技",
					"推荐算法专家",
					"2021-06",
					"至今",
					"主导短视频信息流推荐的多目标精排，用 PyTorch 和 Spark 搭建特征流水线。",
					seq.algorithm,
					[
						["推荐系统", "主导"],
						["召回排序", "主导"],
						["PyTorch", "做过"],
						["Spark", "做过"],
					],
				),
			],
		},
	},
	{
		name: "顾延林",
		number: 3,
		profile: ["硕士", "启衡大学"],
		pool: "tech",
		uploader: "hrbp_recruiter",
		current: {
			daysAgo: 10,
			jobs: [
				job(
					"星澜科技",
					"搜索与大模型应用技术负责人",
					"2022-04",
					"至今",
					"主导搜索排序和 LLM 检索增强生成，负责知识库问答的召回、排序和上线评估。",
					seq.algorithm,
					[
						["搜索算法", "主导"],
						["LLM", "主导"],
						["召回排序", "做过"],
					],
				),
			],
		},
	},
	{
		name: "林沐辰",
		number: 4,
		profile: ["本科", "海岬理工学院"],
		pool: "default",
		sharedWith: "tech",
		uploader: "hrbp_recruiter",
		current: {
			daysAgo: 16,
			jobs: [
				job(
					"星澜科技",
					"首席后端架构师",
					"2020-05",
					"至今",
					"负责 Go 交易服务和 Kubernetes 上的分库分表与容灾，主导大促扩容。",
					seq.backend,
					[
						["Go", "做过"],
						["Kubernetes", "做过"],
						["高并发架构", "主导"],
					],
				),
				job(
					"长风软件",
					"资深支付后端工程师",
					"2016-07",
					"2020-04",
					"负责跨境收单通道的异地多活，使用 Java 和 PostgreSQL。",
					seq.backend,
					[
						["高并发架构", "做过"],
						["Java", "做过"],
						["PostgreSQL", "做过"],
					],
				),
			],
		},
	},
	{
		name: "陆星舟",
		number: 5,
		profile: ["硕士", "海岬理工学院"],
		pool: "tech",
		current: {
			daysAgo: 9,
			jobs: [
				job(
					"乙未网络",
					"数据平台架构师",
					"2021-03",
					"至今",
					"主导外卖履约大数据平台和实时数仓，基于 Spark 和 Flink 构建订单指标，接入 ClickHouse 查询层。",
					seq.data,
					[
						["实时数仓", "主导"],
						["大数据", "主导"],
						["Spark", "做过"],
						["Flink", "做过"],
						["ClickHouse", "做过"],
					],
				),
			],
		},
	},
	{
		name: "许知遥",
		number: 6,
		profile: ["硕士", "南漪商学院"],
		pool: "default",
		sharedWith: "product",
		previous: {
			daysAgo: 120,
			jobs: [
				job(
					"乙未网络",
					"商家增长运营经理",
					"2021-04",
					"2023-10",
					"负责三城新开店商家的留存实验和新客补贴设计。",
					seq.growth,
					[["增长运营", "做过"]],
				),
				growthManager,
			],
		},
		current: {
			daysAgo: 6,
			jobs: [
				job(
					"乙未网络",
					"外卖商家增长运营负责人",
					"2021-04",
					"至今",
					"带领 22 人团队主导外卖商家增长，建立新商入驻和分层补贴机制，提高了首月留存。",
					seq.growth,
					[["增长运营", "主导"]],
				),
				growthManager,
			],
		},
	},
	{
		name: "宋闻溪",
		number: 7,
		profile: ["本科", "南漪商学院"],
		pool: "product",
		current: {
			daysAgo: 13,
			jobs: [
				job(
					"乙未网络",
					"商业化产品专家",
					"2020-08",
					"至今",
					"主导即时配送商家广告商业化产品，负责投放计费与转化归因，完成三城灰度。",
					seq.product,
					[
						["商业化变现", "主导"],
						["产品设计", "做过"],
					],
				),
			],
		},
	},
	{
		name: "唐亦辰",
		number: 8,
		profile: ["本科", "海岬理工学院"],
		pool: "default",
		uploader: "hrbp_recruiter",
		current: {
			daysAgo: 10,
			jobs: [
				job(
					"澜图信息",
					"云原生平台技术专家",
					"2020-06",
					"至今",
					"主导 K8s（Kubernetes）容器平台建设，用 Go 开发多租户控制器并治理集群调度。",
					seq.backend,
					[
						["K8s", "主导"],
						["Go", "做过"],
					],
				),
			],
		},
	},
	{
		name: "韩予哲",
		number: 9,
		profile: ["本科", "明德大学"],
		pool: "default",
		current: {
			daysAgo: 5,
			jobs: [
				job(
					"云枢智能",
					"前端架构师",
					"2022-01",
					"至今",
					"主导 React 工作台前端架构和 TypeScript 组件库，接入大模型流式输出。",
					seq.frontend,
					[
						["前端架构", "主导"],
						["TypeScript", "做过"],
						["大模型", "提到"],
					],
				),
			],
		},
	},
	{
		name: "程书言",
		number: 10,
		profile: ["硕士", "南漪商学院"],
		pool: "product",
		current: {
			daysAgo: 21,
			jobs: [
				job(
					"恒言咨询",
					"高级策略咨询顾问",
					"2021-08",
					"至今",
					"主导新品商业分析，建立回购和渠道归因指标，提供定价策略建议。自述注重团队协作，具备沟通能力和抗压能力。",
					seq.analytics,
					[
						["商业分析", "主导"],
						["团队协作", "提到"],
						["沟通能力", "提到"],
						["抗压能力", "提到"],
					],
				),
			],
		},
	},
	{
		name: "温瑾言",
		number: 11,
		profile: ["硕士", "启衡大学"],
		pool: "default",
		uploader: "hrbp_recruiter",
		current: {
			daysAgo: 14,
			jobs: [
				job(
					"长风软件",
					"资深风控算法工程师",
					"2020-07",
					"至今",
					"负责支付风控策略和反欺诈抽样评估，使用 Python、Spark 跟踪线上误杀率。",
					seq.algorithm,
					[
						["风控策略", "主导"],
						["Python", "做过"],
						["Spark", "做过"],
					],
				),
			],
		},
	},
	{
		name: "杜启明",
		number: 12,
		profile: ["硕士", "明德大学"],
		pool: "tech",
		current: {
			daysAgo: 7,
			jobs: [
				job(
					"甲辰科技",
					"高级推荐算法工程师",
					"2022-03",
					"至今",
					"负责短视频多模态推荐系统的图文召回，并参与长尾内容排序实验。",
					seq.algorithm,
					[
						["推荐系统", "做过"],
						["召回排序", "做过"],
					],
				),
			],
		},
	},
	{
		name: "裴若兰",
		number: 13,
		profile: ["硕士", "南漪商学院"],
		pool: "product",
		current: {
			daysAgo: 10,
			jobs: [
				job(
					"云枢智能",
					"企业级 AI 产品总监",
					"2022-06",
					"至今",
					"主导企业 AI 工作台的产品设计，负责用户访谈和试点交付。",
					seq.product,
					[
						["产品设计", "主导"],
						["用户研究", "做过"],
					],
				),
			],
		},
	},
	{
		name: "戚博涵",
		number: 14,
		profile: ["本科", "海岬理工学院"],
		pool: "default",
		current: {
			daysAgo: 8,
			jobs: [
				job(
					"乙未网络",
					"机器学习平台资深工程师",
					"2021-07",
					"至今",
					"参与推荐系统的实时特征平台研发，对接数据仓库并负责 Spark 训练样本与在线召回特征一致性。",
					seq.data,
					[
						["推荐系统", "做过"],
						["Spark", "做过"],
						["数据仓库", "提到"],
					],
				),
			],
		},
	},
	{
		name: "孟清宇",
		number: 15,
		profile: ["本科", "明德大学"],
		pool: "default",
		uploader: "hrbp_recruiter",
		current: {
			daysAgo: 17,
			jobs: [
				job(
					"拾光传媒",
					"本地生活内容增长负责人",
					"2021-05",
					"至今",
					"负责达人供给和内容运营，搭建城市活动与门店转化跟踪。",
					seq.content,
					[
						["内容运营", "主导"],
						["增长运营", "做过"],
					],
				),
				job(
					"墨白网络",
					"渠道运营经理",
					"2018-06",
					"2021-04",
					"负责广告渠道和代理商培训，跟踪拉新成本。",
					seq.channel,
					[["渠道运营", "做过"]],
				),
			],
		},
	},
	{
		name: "余晨曦",
		number: 16,
		profile: ["硕士", "启衡大学"],
		pool: "default",
		sharedWith: "tech",
		current: {
			daysAgo: 8,
			jobs: [
				job(
					"星澜科技",
					"国际业务后端技术专家",
					"2021-02",
					"至今",
					"负责东南亚交易链路与跨区复制，使用 Go 和 Kubernetes 构建高并发服务。",
					seq.backend,
					[
						["Go", "做过"],
						["Kubernetes", "做过"],
						["高并发架构", "主导"],
					],
				),
			],
		},
	},
];

export const batchCandidates: BatchCandidate[] = [
	{
		candidateId: "CAND-IBG-2026-01",
		name: "方叙白",
		number: 21,
		pool: "tech",
		recruitment: "校招",
		educations: [
			{
				school: "明德大学",
				major: "计算机科学与技术",
				education: "博士",
				schoolTier: "985",
				overseas: false,
				start: "2021-09",
				end: "2026-06",
				graduationYear: 2026,
			},
			{
				school: "启衡大学",
				major: "软件工程",
				education: "本科",
				schoolTier: "985",
				overseas: false,
				start: "2017-09",
				end: "2021-06",
				graduationYear: 2021,
			},
		],
		jobs: [
			{
				type: "internship",
				company: "云枢智能",
				title: "大模型算法实习生",
				start: "2025-05",
				end: "2025-11",
				description:
					"参与多模态大语言模型后训练与强化学习对齐，基于 PyTorch 搭建离线评测基准。",
				...reading(seq.algorithm, [
					["大模型", "主导"],
					["PyTorch", "做过"],
				]),
			},
			{
				type: "project",
				company: "明德大学人工智能实验室",
				title: "稀疏注意力推理加速项目负责人",
				start: "2024-03",
				end: "2025-04",
				description:
					"独立设计长上下文稀疏 KV Cache 压缩方案并编写 CUDA 算子，推理显存占用降低 42%。",
				...reading(seq.algorithm, [
					["推理加速", "主导"],
					["CUDA", "做过"],
				]),
			},
		],
	},
	{
		candidateId: "CAND-IBG-2025-02",
		name: "叶知微",
		number: 22,
		pool: "tech",
		recruitment: "校招",
		educations: [
			{
				school: "星海理工学院",
				major: "人工智能",
				education: "硕士",
				schoolTier: "QS100",
				overseas: true,
				start: "2023-09",
				end: "2025-06",
				graduationYear: 2025,
			},
			{
				school: "启衡大学",
				major: "计算机科学与技术",
				education: "本科",
				schoolTier: "985",
				overseas: false,
				start: "2019-09",
				end: "2023-06",
				graduationYear: 2023,
			},
		],
		jobs: [
			{
				type: "internship",
				company: "甲辰科技",
				title: "推荐算法实习生",
				start: "2024-06",
				end: "2025-01",
				description:
					"参与短视频信息流推荐的多目标精排和冷启动召回建模，使用 PyTorch 完成线上实验迭代。",
				...reading(seq.algorithm, [
					["推荐系统", "做过"],
					["召回排序", "做过"],
					["PyTorch", "做过"],
				]),
			},
			{
				type: "project",
				company: "启衡大学数据挖掘课题组",
				title: "序列推荐特征框架研发",
				start: "2023-09",
				end: "2024-05",
				description:
					"主导跨域用户行为序列建模项目，使用 Python 开源实验复现框架并在公开榜单取得前三。",
				...reading(seq.algorithm, [
					["推荐系统", "主导"],
					["Python", "做过"],
				]),
			},
		],
	},
	{
		candidateId: "CAND-IBG-2026-03",
		name: "宋明轩",
		number: 23,
		pool: "default",
		recruitment: "实习",
		educations: [
			{
				school: "启衡大学",
				major: "数据科学",
				education: "硕士",
				schoolTier: "985",
				overseas: false,
				start: "2023-09",
				end: "2026-06",
				graduationYear: 2026,
			},
			{
				school: "海岬理工学院",
				major: "数学与应用数学",
				education: "本科",
				schoolTier: "211",
				overseas: false,
				start: "2019-09",
				end: "2023-06",
				graduationYear: 2023,
			},
		],
		jobs: [
			{
				type: "internship",
				company: "星澜科技",
				title: "大模型应用算法实习生",
				start: "2025-07",
				end: "2025-11",
				description:
					"负责大模型工具调用链路与知识库检索增强优化，使用 Python 搭建自动化回归评测。",
				...reading(seq.algorithm, [
					["大模型", "做过"],
					["Python", "做过"],
				]),
			},
			{
				type: "project",
				company: "",
				title: "开源多智能体评测框架核心作者",
				start: "2024-10",
				end: "2025-06",
				description:
					"从 0 到 1 搭建开源大模型多智能体评测基准与沙箱执行器，累计获得 1.2k GitHub Star。",
				...reading(seq.algorithm, [
					["大模型", "主导"],
					["Python", "做过"],
				]),
			},
		],
	},
	{
		candidateId: "CAND-IBG-2024-04",
		name: "梁景行",
		number: 24,
		pool: "tech",
		recruitment: "社招",
		educations: [
			{
				school: "启衡大学",
				major: "软件工程",
				education: "硕士",
				schoolTier: "985",
				overseas: false,
				start: "2019-09",
				end: "2022-06",
				graduationYear: 2022,
			},
			{
				school: "启衡大学",
				major: "计算机科学与技术",
				education: "本科",
				schoolTier: "985",
				overseas: false,
				start: "2015-09",
				end: "2019-06",
				graduationYear: 2019,
			},
		],
		jobs: [
			{
				type: "work",
				company: "星澜科技",
				title: "高级推荐算法工程师",
				start: "2022-07",
				end: "至今",
				description:
					"负责电商搜索推荐系统的多目标精排与实时特征工程，基于 Spark 建设样本管线。",
				...reading(seq.algorithm, [
					["推荐系统", "主导"],
					["召回排序", "做过"],
					["Spark", "做过"],
				]),
			},
			{
				type: "project",
				company: "",
				title: "开源轻量推理引擎项目发起人",
				start: "2024-01",
				end: "2025-09",
				description:
					"业余从 0 到 1 发起开源轻量大模型推理引擎，手写 CUDA 量化算子支持单卡高吞吐推理。",
				...reading(seq.algorithm, [
					["推理加速", "主导"],
					["CUDA", "主导"],
				]),
			},
		],
	},
];

export const touches: {
	name: string;
	author: "admin" | "hrbp_recruiter";
	daysAgo: number;
	due: number | null;
	intent: Touch["intent"];
	notes: string;
}[] = [
	{
		name: "周明远",
		author: "hrbp_recruiter",
		daysAgo: 28,
		due: -10,
		intent: "开放可聊",
		notes: "希望继续做推理加速，目前带推理平台小组。",
	},
	{
		name: "周明远",
		author: "admin",
		daysAgo: 5,
		due: 0,
		intent: "推进中",
		notes: "一面反馈积极。希望年终奖后3月再确定入职时间，今天确认复试档期。",
	},
	{
		name: "沈清禾",
		author: "admin",
		daysAgo: 9,
		due: -2,
		intent: "开放可聊",
		notes:
			"考虑海外/新加坡机会，也愿意了解国内推荐算法方向。已有约定，等回访。",
	},
	{
		name: "顾延林",
		author: "hrbp_recruiter",
		daysAgo: 6,
		due: 0,
		intent: "积极看机会",
		notes: "希望负责检索增强生成核心研发，今天沟通岗位范围。",
	},
	{
		name: "林沐辰",
		author: "admin",
		daysAgo: 14,
		due: -1,
		intent: "开放可聊",
		notes: "有意了解海外或新加坡机会，关注跨境交易平台。",
	},
	{
		name: "陆星舟",
		author: "admin",
		daysAgo: 3,
		due: 4,
		intent: "积极看机会",
		notes: "想了解数据平台负责人的团队配置与业务范围。",
	},
	{
		name: "许知遥",
		author: "admin",
		daysAgo: 4,
		due: 3,
		intent: "推进中",
		notes: "已约业务负责人下周聊，偏好有商家增长团队的岗位。",
	},
	{
		name: "宋闻溪",
		author: "admin",
		daysAgo: 12,
		due: 10,
		intent: "开放可聊",
		notes: "愿意了解即时配送商家产品，想先核对商业化阶段。",
	},
	{
		name: "唐亦辰",
		author: "hrbp_recruiter",
		daysAgo: 7,
		due: -1,
		intent: "开放可聊",
		notes: "愿意考虑云原生平台，待确认做平台还是业务后端。",
	},
	{
		name: "韩予哲",
		author: "admin",
		daysAgo: 2,
		due: 5,
		intent: "积极看机会",
		notes: "希望继续做面向复杂工作流的前端架构。",
	},
	{
		name: "程书言",
		author: "admin",
		daysAgo: 20,
		due: 45,
		intent: "暂不看机会",
		notes: "目前在交付一个咨询项目，下季度可再问。",
	},
	{
		name: "温瑾言",
		author: "hrbp_recruiter",
		daysAgo: 11,
		due: null,
		intent: null,
		notes: "已通话，尚未确认求职时间。",
	},
	{
		name: "裴若兰",
		author: "admin",
		daysAgo: 8,
		due: 7,
		intent: "开放可聊",
		notes: "考虑海外 AI 产品机会，希望继续做企业试点。",
	},
	{
		name: "孟清宇",
		author: "hrbp_recruiter",
		daysAgo: 15,
		due: null,
		intent: "暂不联系",
		notes: "候选人要求停止联系，保留沟通记录。",
	},
	{
		name: "余晨曦",
		author: "admin",
		daysAgo: 6,
		due: 6,
		intent: "积极看机会",
		notes: "目前在新加坡，关注海外交易架构岗位，也考虑回国加入国际化团队。",
	},
];

export const employeeHistory = {
	empId: "E1003",
	entries: [
		{
			author: "hrbp_recruiter",
			touched: "2020-07-12",
			intent: "积极看机会",
			nextFollowUp: "2020-07-20",
			notes: "入职前寻访：有实时推荐经验，已约技术面试。",
		},
		{
			author: "admin",
			touched: "2020-08-03",
			intent: "推进中",
			nextFollowUp: null,
			notes: "已接受录用，预计 9 月加入数据平台部。",
		},
	] satisfies (Touch & { author: AccountKey })[],
};

export function contacts(number: number) {
	const suffix = String(number).padStart(2, "0");
	return {
		phone: `+1 202-555-01${suffix}`,
		email: `candidate-${suffix}@example.test`,
		wechat: "",
	};
}

export function resumeFor(candidate: Candidate, version: Version): Resume {
	const [education, school] = candidate.profile;
	return {
		name: candidate.name,
		education,
		school,
		recruitment: candidate.recruitment ?? "社招",
		contacts: contacts(candidate.number),
		experiences: version.jobs.map(
			({ company, title, description, start, end }) => ({
				company,
				title,
				description,
				start,
				end,
			}),
		),
	};
}

export const pendingImports: {
	owner: "admin" | "hrbp_recruiter";
	pool: PoolKey;
	filename: string;
	resume: Resume;
	failure?: string;
}[] = [
	{
		owner: "admin",
		pool: "tech",
		filename: "猎头推荐_周明远.pdf",
		resume: {
			name: "周明远",
			school: "启衡大学",
			education: "硕士",
			contacts: { ...contacts(1), email: "updated-01@example.test" },
			experiences: [
				{
					company: "云枢智能",
					title: "大模型推理首席架构师",
					start: "2023-03",
					end: "至今",
					description: "主导多模态视觉推理集群落地，负责调整 GPU 调度与容量。",
				},
			],
		},
	},
	{
		owner: "admin",
		pool: "default",
		filename: "扫描件_林夏.pdf",
		resume: {
			name: "林夏（扫描件样例）",
			school: "",
			education: "",
			contacts: { phone: "", email: "", wechat: "" },
			experiences: [],
		},
		failure: "扫描件中的任职日期未能识别，请核对原件后重试或手工填写。",
	},
	{
		owner: "hrbp_recruiter",
		pool: "tech",
		filename: "苏晚晴_数据科学家.pdf",
		resume: {
			name: "苏晚晴",
			school: "明德大学",
			education: "硕士",
			contacts: contacts(99),
			experiences: [
				{
					company: "乙未网络",
					title: "高级数据科学家",
					start: "2022-05",
					end: "",
					description:
						"主导外卖履约时效预测和动态定价实验，使用 Spark 评估补贴效果。",
				},
			],
		},
	},
];

export const vocabulary = {
	groups: {
		人工智能: [
			"大模型",
			"推理加速",
			"推荐系统",
			"召回排序",
			"搜索算法",
			"风控策略",
			"用户画像",
			"PyTorch",
			"CUDA",
			"vLLM",
			"Python",
			"算法工程师",
			"机器学习平台资深工程师",
		],
		大模型: [
			"大模型算法实习生",
			"大模型应用算法实习生",
			"开源多智能体评测框架核心作者",
		],
		推理加速: [
			"资深大模型推理架构师",
			"稀疏注意力推理加速项目负责人",
			"开源轻量推理引擎项目发起人",
		],
		推荐系统: [
			"推荐系统工程师",
			"推荐系统实习生",
			"推荐算法实习生",
			"序列推荐特征框架研发",
		],
		推荐系统工程师: [
			"推荐系统高级工程师",
			"高级推荐算法工程师",
			"推荐算法专家",
		],
		搜索算法: ["搜索与大模型应用技术负责人"],
		风控策略: ["资深风控算法工程师"],
		大数据: [
			"Spark",
			"Flink",
			"ClickHouse",
			"数据仓库",
			"数据平台架构师",
			"数据挖掘工程师",
		],
		数据仓库: ["数据仓库工程师"],
		云原生: ["Kubernetes", "云原生平台技术专家"],
		后端开发: [
			"Go",
			"Java",
			"PostgreSQL",
			"高并发架构",
			"分库分表",
			"支付网关",
			"后端开发工程师",
			"软件工程师",
		],
		后端开发工程师: [
			"首席后端架构师",
			"资深支付后端工程师",
			"国际业务后端技术专家",
		],
		前端开发: ["前端架构", "TypeScript", "组件库", "前端开发工程师"],
		前端架构: ["前端架构师"],
		增长与商业化: [
			"商业化变现",
			"增长运营",
			"渠道运营",
			"内容运营",
			"广告投放",
			"创作者激励",
		],
		增长运营: ["高级用户增长运营经理", "外卖商家增长运营负责人"],
		内容运营: ["内容运营主管", "本地生活内容增长负责人"],
		渠道运营: ["渠道运营经理"],
		产品设计: ["产品经理"],
		产品经理: ["商业化产品专家", "企业级 AI 产品总监"],
		用户研究: ["可用性测试", "用户研究员"],
		商业分析: ["咨询顾问"],
		咨询顾问: ["高级策略咨询顾问"],
		市场营销: ["品牌传播", "活动策划", "市场经理"],
		人力资源: ["招聘", "人才盘点"],
		招聘: ["技术招聘", "招聘顾问"],
	},
	aliases: {
		大语言模型: "大模型",
		LLM: "大模型",
		K8s: "Kubernetes",
		实时数仓: "数据仓库",
	},
	excluded: ["沟通能力", "抗压能力", "团队协作"],
};

const recommendation = reading(seq.algorithm, [
	["推荐系统", "做过"],
	["召回排序", "做过"],
]);

// 仓库合成 HRIS 样例中，入职前任职的抽取与序列对齐结果。
export const employeeReadings: [
	employee: string,
	company: string,
	title: string,
	result: Reading,
][] = [
	[
		"E1001",
		"星澜科技",
		"后端开发工程师",
		reading(seq.backend, [["分库分表", "主导"]]),
	],
	[
		"E1003",
		"云枢智能",
		"算法工程师",
		reading(seq.algorithm, [
			["推荐系统", "主导"],
			["召回排序", "做过"],
			["Python", "做过"],
			["Spark", "做过"],
		]),
	],
	[
		"E1003",
		"远岸数据",
		"数据挖掘工程师",
		reading(seq.algorithm, [["用户画像", "做过"]]),
	],
	[
		"E1004",
		"墨白网络",
		"产品经理",
		reading(seq.product, [
			["广告投放", "做过"],
			["产品设计", "做过"],
		]),
	],
	[
		"E1005",
		"星澜科技",
		"后端开发工程师",
		reading(seq.backend, [
			["Go", "做过"],
			["风控策略", "做过"],
		]),
	],
	[
		"E1007",
		"广域人才",
		"招聘顾问",
		reading(seq.hr, [
			["技术招聘", "做过"],
			["人才盘点", "做过"],
		]),
	],
	[
		"E1009",
		"澜图信息",
		"前端开发工程师",
		reading(seq.frontend, [
			["前端架构", "做过"],
			["组件库", "做过"],
		]),
	],
	[
		"E1010",
		"拾光传媒",
		"内容运营",
		reading(seq.content, [
			["内容运营", "做过"],
			["创作者激励", "做过"],
		]),
	],
	[
		"E1012",
		"恒言咨询",
		"咨询顾问",
		reading(seq.analytics, [["商业分析", "做过"]]),
	],
	[
		"E1013",
		"云舸文化",
		"市场经理",
		reading(seq.marketing, [
			["品牌传播", "做过"],
			["活动策划", "做过"],
		]),
	],
	[
		"E1014",
		"星澜科技",
		"渠道运营",
		reading(seq.channel, [["渠道运营", "做过"]]),
	],
	[
		"E1016",
		"长风软件",
		"软件工程师",
		reading(seq.backend, [
			["支付网关", "做过"],
			["风控策略", "提到"],
		]),
	],
	[
		"E1017",
		"远岸数据",
		"数据仓库工程师",
		reading(seq.data, [
			["数据仓库", "做过"],
			["Spark", "做过"],
		]),
	],
	[
		"E1018",
		"墨白网络",
		"用户研究员",
		reading(seq.research, [
			["用户研究", "做过"],
			["可用性测试", "做过"],
		]),
	],
	[
		"E1020",
		"拾光传媒",
		"内容运营主管",
		reading(seq.content, [["内容运营", "做过"]]),
	],
	["E1026", "乙未网络", "推荐系统工程师", recommendation],
	["E1026", "甲辰科技", "推荐系统工程师", recommendation],
	["E1027", "甲辰科技", "推荐系统工程师", recommendation],
	["E1028", "乙未网络", "推荐系统工程师", recommendation],
	[
		"E1029",
		"甲辰科技",
		"推荐系统实习生",
		reading(seq.algorithm, [["推荐系统", "做过"]]),
	],
];
