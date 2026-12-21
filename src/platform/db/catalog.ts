/** 查询理解提示词、SQL 白名单（server/sandbox.ts）与条件说明（server/explain.ts）的唯一定义；变更后需重跑 eval:understand。 */
import type { PgViewWithSelection } from "drizzle-orm/pg-core";
import { type DimKey, KIND_NAMES } from "#/kernel/dimensions";
import { EXPERIENCE_TYPE_NAMES } from "#/kernel/experience";
import {
	cacheByModules,
	type ModuleId,
	type ModuleSet,
	moduleActive,
} from "#/kernel/modules";
import { STATUS_FIELD } from "#/kernel/person-status";
import type {
	catalogEducation,
	catalogExperience,
	catalogInterview,
	catalogInterviewRound,
	catalogPerson,
	catalogRating,
	catalogScale,
	catalogStatus,
	catalogTouch,
} from "./schema";

type ColumnsOf<V> =
	V extends PgViewWithSelection<string, boolean, infer F>
		? keyof F & string
		: never;

/**
 * says 与 dimension 仅用于 server/explain.ts，不进入提示词。
 * module 标注只在对应模块启用时才进入提示词与 SQL 白名单的部分。
 */
type CatalogColumn<C extends string = string> = {
	type: "text" | "int" | "date" | "text[]";
	label: string;
	meaning: string;
	says?: Record<string, string>;
	dimension?: DimKey;
	module?: ModuleId;
} & ({ values?: "enum" } | { values: "ordinal"; rank: C });

export type CatalogRelation<C extends string = string> = {
	name: string;
	label: string;
	rows: string;
	columns: Record<C, CatalogColumn<C>>;
	notes: string[];
	module?: ModuleId;
};

const person: CatalogRelation<ColumnsOf<typeof catalogPerson>> = {
	name: "person",
	label: "人才",
	rows: "一个可见的人",
	columns: {
		touch_intent: {
			type: "text",
			label: STATUS_FIELD.intent,
			dimension: "touchIntent",
			module: "pool",
			values: "enum",
			meaning:
				"非在职人才最近明确的意向；未触达表示没有记录，已联系未明确表示有记录但没有意向。在职员工为空。",
		},
		last_touched_at: {
			type: "date",
			label: STATUS_FIELD.lastTouched,
			module: "pool",
			meaning:
				"最近一次填了联系日期的联系；没填日期的记录不计。空值表示还没有带日期的联系或为在职员工。查从未联系的候选人用 touch_intent = '未触达'。",
		},
		next_follow_up_at: {
			type: "date",
			label: STATUS_FIELD.nextFollowUp,
			module: "pool",
			meaning: "最近一次联系约定的回访日。未约定或在职员工为空。",
		},
		talent_type: {
			type: "text",
			label: STATUS_FIELD.talentType,
			dimension: "talentType",
			module: "pool",
			values: "enum",
			meaning:
				"有权查看的在职员工或外部候选人；只有外部资料的人没有内部职级、部门、入职日、绩效",
		},
		person_id: {
			type: "text",
			label: "人员编号",
			meaning: "只作关联键：rating.person_id = p.person_id",
		},
		level_band: {
			type: "text",
			label: "职级档",
			dimension: "level",
			meaning: "当前职级归入的档",
			values: "ordinal",
			rank: "level_rank",
		},
		level_rank: {
			type: "int",
			label: "职级档高",
			meaning: "越大越高；「某档及以上」比它",
		},
		education: {
			type: "text",
			label: "学历",
			dimension: "education",
			meaning: "最高学历：高中及以下、大专、本科、硕士、博士",
			values: "ordinal",
			rank: "education_rank",
		},
		education_rank: {
			type: "int",
			label: "学历档高",
			meaning: "越大越高",
		},
		school: {
			type: "text",
			label: "学校",
			meaning: "最高学历那所学校的名字",
		},
		major: {
			type: "text",
			label: "专业",
			meaning: "最高学历对应的专业名称；多段教育中的各段专业查 education 视图",
		},
		graduation_year: {
			type: "int",
			label: "毕业年份",
			meaning:
				"最高学历的毕业年份（四位整数，如 2025、2026）；多段教育查 education 视图",
		},
		school_tier: {
			type: "text",
			label: "学校档",
			dimension: "schoolTier",
			meaning:
				"最高学历那所学校的档（985、211、QS100 这类），档与档之间不比高低",
			values: "enum",
		},
		overseas: {
			type: "text",
			label: "海外学历",
			dimension: "overseas",
			meaning: "最高学历是不是海外取得：是、否；为空表示没有记录",
			values: "enum",
		},
		recruitment: {
			type: "text",
			label: "招聘渠道",
			dimension: "recruitment",
			meaning: "校招、社招这类",
			values: "enum",
		},
		hire_date: { type: "date", label: "入职日", meaning: "入职公司的日期" },
		cur_dept: {
			type: "text",
			label: "当前部门",
			meaning: "当前任职的末级部门",
		},
		cur_seq_l1: {
			type: "text",
			label: "当前一级序列",
			meaning: "技术、运营这类",
		},
		cur_seq_l2: {
			type: "text",
			label: "当前二级序列",
			meaning: "后端开发这类",
		},
		cur_seq_l3: { type: "text", label: "当前三级序列", meaning: "更细的序列" },
	},
	notes: ["空值表示没有记录，不表示任何一档。"],
};

const experience: CatalogRelation<ColumnsOf<typeof catalogExperience>> = {
	name: "experience",
	label: "工作经历",
	rows: "一段工作经历（公司内的一段任职，或外部的一段经历）",
	columns: {
		id: { type: "int", label: "段", meaning: "经历主键" },
		person_id: { type: "text", label: "人员编号", meaning: "只作关联键" },
		kind: {
			type: "text",
			label: "来源",
			dimension: "kind",
			meaning: "internal 表示公司内任职，external 表示外部经历",
			values: "enum",
			says: KIND_NAMES,
		},
		experience_type: {
			type: "text",
			label: "经历类型",
			dimension: "experienceType",
			meaning:
				"work 为全职工作，internship 为实习，project 为独立科研/校园/开源项目；公司内任职固定为 work",
			values: "enum",
			says: EXPERIENCE_TYPE_NAMES,
		},
		start_date: { type: "date", label: "开始", meaning: "开始日期" },
		end_date: {
			type: "date",
			label: "结束",
			meaning: "结束日期；为空表示至今",
		},
		months: {
			type: "int",
			label: "月数",
			dimension: "minMonths",
			meaning: "单段持续月数",
		},
		company: {
			type: "text",
			label: "公司",
			meaning: "外部雇主名称；公司内任职为空",
		},
		company_tag: {
			type: "text",
			label: "公司档",
			dimension: "companyTag",
			meaning: "人事登记的外部公司档次；公司内任职为空",
			values: "enum",
		},
		company_nature: {
			type: "text",
			label: "企业性质",
			meaning: "人事登记的外部企业性质（如民企、外企、国企）",
			values: "enum",
		},
		company_name: {
			type: "text",
			label: "公司规范名",
			meaning: "company 映射后的标准公司名；未匹配时为空",
		},
		company_group: {
			type: "text",
			label: "集团",
			meaning: "所属集团名称；无上级集团时为自身",
		},
		main_industries: {
			type: "text[]",
			label: "主营行业",
			dimension: "industry",
			meaning: "外部公司主营行业（含所有上级行业）",
			values: "enum",
		},
		industries: {
			type: "text[]",
			label: "涉足行业",
			meaning: "外部公司全部涉足行业（含主营及所有上级行业）",
			values: "enum",
		},
		company_circles: {
			type: "text[]",
			label: "名企组合",
			meaning: "外部公司所属的名企集合（如四大、MBB）",
			values: "enum",
		},
		department: {
			type: "text",
			label: "部门",
			meaning: "公司内任职末级部门；外部经历为空",
		},
		department_path: {
			type: "text",
			label: "部门路径",
			meaning: "公司内任职完整部门路径；外部经历为空",
		},
		title: { type: "text", label: "岗位", meaning: "岗位名称" },
		level: {
			type: "text",
			label: "职级原文",
			meaning: "公司内任职登记的原始职级；外部经历为空",
		},
		seq_l1: {
			type: "text",
			label: "一级序列",
			dimension: "seq",
			meaning: "内部登记序列或外部模型对齐序列",
		},
		seq_l2: { type: "text", label: "二级序列", meaning: "与一级序列成对" },
		skills: {
			type: "text[]",
			label: "能力词",
			dimension: "skill",
			meaning: "外部简历抽取能力词的标准写法（含上位词）",
		},
	},
	notes: [
		"待业记录不进入本视图。",
		"experience_type 区分 work / internship / project；仅在 HR 明确限定经历类型时筛选。",
		"公司属性仅存在于外部经历，部门属性仅存在于内部任职，两者互斥。",
		"行业、集团、名企组合描述雇主背景而非个人职责；工作内容仍通过 seek 检索。",
		"行业数组已展开所有上级节点：:v = any(e.main_industries) 匹配上级行业即包含其全部细分。",
		"未关联公司或无行业标注时行业列为空，不满足任何行业条件（含否定条件）。",
		"工作内容不要直接用 title 或 department 字面筛选，应通过 seek 召回与判据过滤。",
	],
};

const education: CatalogRelation<ColumnsOf<typeof catalogEducation>> = {
	name: "education",
	label: "教育经历",
	rows: "一个可见的人的一段教育经历（本科、硕士、博士等各自一行）",
	columns: {
		person_id: {
			type: "text",
			label: "人员编号",
			meaning: "只作关联键：education.person_id = p.person_id",
		},
		education: {
			type: "text",
			label: "学历",
			dimension: "education",
			meaning: "这一段的学历档：高中及以下、大专、本科、硕士、博士",
			values: "ordinal",
			rank: "education_rank",
		},
		education_rank: {
			type: "int",
			label: "学历档高",
			meaning: "越大越高",
		},
		school: {
			type: "text",
			label: "学校",
			meaning: "这一段就读学校的名字，按包含匹配",
		},
		major: {
			type: "text",
			label: "专业",
			meaning: "这一段就读专业的名字，按包含匹配",
		},
		school_tier: {
			type: "text",
			label: "学校档",
			dimension: "schoolTier",
			meaning: "这一段学校的档（985、211、QS100 这类），档与档之间不比高低",
			values: "enum",
		},
		overseas: {
			type: "text",
			label: "海外学历",
			dimension: "overseas",
			meaning: "这一段是不是在海外取得：是、否；为空表示没有记录",
			values: "enum",
		},
		graduation_year: {
			type: "int",
			label: "毕业年份",
			meaning: "这一段的毕业年份（四位整数，如 2025、2026）",
		},
		start_date: {
			type: "date",
			label: "入学日期",
			meaning: "这一段教育的开始日期，可能为空",
		},
		end_date: {
			type: "date",
			label: "毕业日期",
			meaning: "这一段教育的结束日期，可能为空",
		},
	},
	notes: [
		"查多段教育组合条件（如本科 985 且硕士计算机/AI 专业、25/26 届）用 exists (select 1 from education ed where ed.person_id = p.person_id and ...) 分别约束每一段。",
		"只有最高学历汇总、没有拆分教育段的人在这里也有一行（入学、毕业日期为空）；只查最高学历时仍优先读 person。",
	],
};

const touch: CatalogRelation<ColumnsOf<typeof catalogTouch>> = {
	name: "touch",
	label: "联系记录",
	module: "pool",
	rows: "可见外部候选人的一次联系",
	columns: {
		person_id: { type: "text", label: "人员编号", meaning: "与候选人关联" },
		touched_at: {
			type: "date",
			label: "联系日期",
			meaning: "未填时使用 UTC 登记日",
		},
		intent: {
			type: "text",
			label: "当次求职意向",
			meaning: "此次联系中明确登记的意向",
			values: "enum",
		},
		next_follow_up_at: {
			type: "date",
			label: "约定回访日",
			meaning: "此次联系约定的日期",
		},
		notes: {
			type: "text",
			label: "沟通备注",
			meaning: "当次沟通摘要，可按内容匹配",
		},
	},
	notes: [
		"历史沟通内容查 touch.notes，当前求职意向和从未联系查 p.touch_intent。",
	],
};

const interview: CatalogRelation<ColumnsOf<typeof catalogInterview>> = {
	name: "interview",
	label: "历史面试",
	module: "pool",
	rows: "一个可见的人的一次历史招聘/面试流程（多次投递各自一行）",
	columns: {
		id: {
			type: "int",
			label: "流程编号",
			meaning: "与 interview_round.process_id 关联",
		},
		person_id: {
			type: "text",
			label: "人员编号",
			meaning: "只作关联键：interview.person_id = p.person_id",
		},
		recruitment: {
			type: "text",
			label: "投递渠道",
			meaning: "当次投递来源，例如社招、校招、实习",
			values: "enum",
		},
		job_title: {
			type: "text",
			label: "面试岗位",
			meaning: "当时面试的岗位名称，可按包含匹配",
		},
		job_seq_l1: {
			type: "text",
			label: "岗位一级序列",
			meaning: "当时面试岗位的一级序列",
		},
		job_seq_l2: {
			type: "text",
			label: "岗位二级序列",
			meaning: "当时面试岗位的二级序列",
		},
		target_level: {
			type: "text",
			label: "面试职级",
			meaning: "当时面试的岗位职级或定级",
		},
		applied_at: {
			type: "date",
			label: "投递日期",
			meaning: "当次流程的申请或开始日期",
		},
		ended_at: {
			type: "date",
			label: "结束日期",
			meaning: "当次流程的结束日期",
		},
		outcome: {
			type: "text",
			label: "流程结论",
			meaning: "例如通过未入职、面试通过、未通过、流程中止、未面试",
			values: "enum",
		},
		outcome_reason: {
			type: "text",
			label: "结论原因",
			meaning: "例如 HC冻结、定级不符、Offer拒接、业务匹配度，可按包含匹配",
		},
		overall_score: {
			type: "text",
			label: "综合评分原文",
			meaning: "源系统记录的原始综合评分文字，不同流程口径可能不同",
		},
		round_count: {
			type: "int",
			label: "面试轮数",
			meaning: "该流程已记录的面试轮次数量",
		},
		has_evaluation: {
			type: "text",
			label: "有面试评价",
			meaning: "是否存在有效历史评价：是、否",
			values: "enum",
		},
		evaluation_missing: {
			type: "text",
			label: "评价缺失",
			meaning: "历史评价是否缺失或未面试：是、否",
			values: "enum",
		},
		summary_text: {
			type: "text",
			label: "面评汇总文本",
			meaning: "各轮评语、优势、不足与风险点的聚合文字，供 ilike 关键词筛选",
		},
	},
	notes: [
		"历史面试评价反映的是当时岗位与职级下的表现，不同流程评分不横向归一化，也不参与经历相关性排名。",
		"查历史面试在人的条件里写 exists (select 1 from interview iv where iv.person_id = p.person_id and ...)；写否定条件时同时要求存在历史面试记录。",
		"历史面试未通过不代表不适合新岗位，仅在 HR 明确要求时才按历史面评筛选或排除。",
	],
};

const interviewRound: CatalogRelation<ColumnsOf<typeof catalogInterviewRound>> =
	{
		name: "interview_round",
		label: "面试轮次",
		module: "pool",
		rows: "一次历史面试流程中的单轮面试评价（不含面试官身份）",
		columns: {
			process_id: {
				type: "int",
				label: "流程编号",
				meaning: "关联 interview.id",
			},
			person_id: {
				type: "text",
				label: "人员编号",
				meaning: "只作关联键：interview_round.person_id = p.person_id",
			},
			job_title: {
				type: "text",
				label: "面试岗位",
				meaning: "所属流程的面试岗位",
			},
			target_level: {
				type: "text",
				label: "面试职级",
				meaning: "所属流程的面试职级",
			},
			round_no: {
				type: "int",
				label: "轮次序号",
				meaning: "从 1 开始的轮次序号",
			},
			round_name: {
				type: "text",
				label: "轮次名称",
				meaning: "例如一面、二面、三面、HR面",
			},
			interviewed_at: {
				type: "date",
				label: "面试日期",
				meaning: "本轮面试日期",
			},
			result: {
				type: "text",
				label: "单轮结论",
				meaning: "例如通过、待定、未通过",
				values: "enum",
			},
			round_score: {
				type: "text",
				label: "单轮评分原文",
				meaning: "本轮原始评分文字，不同流程不直接比较",
			},
			comment: {
				type: "text",
				label: "面试评语",
				meaning: "本轮主观评语原文，可按包含匹配",
			},
			strengths: {
				type: "text",
				label: "候选人优势",
				meaning: "本轮记录的优势要点，可按包含匹配",
			},
			weaknesses: {
				type: "text",
				label: "候选人不足",
				meaning: "本轮记录的不足要点，可按包含匹配",
			},
			risks: {
				type: "text",
				label: "风险与待确认",
				meaning: "本轮记录的风险点或待确认事项，可按包含匹配",
			},
		},
		notes: [
			"需要按单轮结论、评语、优势、不足或风险点筛选时查 interview_round，可单独关联 person_id；同时限定流程时在 interview 的子查询内嵌套 exists (select 1 from interview_round ir where ir.process_id = iv.id and ...)。",
		],
	};
const rating: CatalogRelation<ColumnsOf<typeof catalogRating>> = {
	name: "rating",
	label: "评级",
	rows: "一个人在一条评级流里的一期评级（例如一期绩效）",
	columns: {
		person_id: { type: "text", label: "人员编号", meaning: "只作关联键" },
		stream: {
			type: "text",
			label: "记录流",
			meaning: "哪一条评级流，例如绩效；有哪些流用 discover 查",
			values: "enum",
		},
		period_start: { type: "date", label: "期始", meaning: "这一期的开始日" },
		period_end: { type: "date", label: "期末", meaning: "这一期的结束日" },
		value: {
			type: "text",
			label: "档",
			meaning: "这一期评的档",
			values: "ordinal",
			rank: "value_rank",
		},
		value_rank: {
			type: "int",
			label: "档高",
			meaning: "这一档在 scale 里的高低，越大越高",
		},
	},
	notes: [
		"同一人同一流同一期只有一行，修订只留最终一条。",
		"没有某一期的行表示那一期没有记录，不算任何一档，也不算低或高。",
		"没有任何记录的人不满足关于这条流的任何条件，包括「从没拿过 C」这样的否定：写否定时同时要求有记录。",
		"「近三年」按日期算：period_end >= current_date - interval '3 years'，不按期数换算。",
		"比高低只比 value_rank，档高从 scale 查，不比档名字面。",
	],
};

const status: CatalogRelation<ColumnsOf<typeof catalogStatus>> = {
	name: "status",
	label: "状态",
	rows: "一个人在一条状态流里的一段（例如在高潜池里的一段时间）",
	columns: {
		person_id: { type: "text", label: "人员编号", meaning: "只作关联键" },
		stream: {
			type: "text",
			label: "记录流",
			meaning: "哪一条状态流，例如高潜池；有哪些流用 discover 查",
			values: "enum",
		},
		value: {
			type: "text",
			label: "状态",
			meaning: "这一段处于什么状态",
			values: "enum",
		},
		valid_from: { type: "date", label: "起", meaning: "这一段的开始日" },
		valid_to: {
			type: "date",
			label: "止",
			meaning: "这一段的结束日；为空表示仍有效",
		},
	},
	notes: [
		"「现在在」是 valid_to is null or valid_to >= current_date。",
		"没有行表示没有记录。",
	],
};

const scale: CatalogRelation<ColumnsOf<typeof catalogScale>> = {
	name: "scale",
	label: "档位表",
	rows: "一个档：职级档（stream = 'level'）、学历档（'education'）和各评级流的档",
	columns: {
		stream: { type: "text", label: "流", meaning: "哪一套档" },
		value: { type: "text", label: "档名", meaning: "档的名字" },
		rank: { type: "int", label: "档高", meaning: "越大越高" },
	},
	notes: [
		"「A 及以上」写成 r.value_rank >= (select s.rank from scale s where s.stream = r.stream and s.value = 'A')。",
		"职级和学历的「某档及以上」同样比档高：p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)。",
	],
};

/** 检索外壳按条件 seek 物化的临时命中表；仅能通过别名 h 访问，不可在子查询 FROM 中直接引用。 */
export const HIT: CatalogRelation<
	"experience_id" | "person_id" | "route" | "phrase" | "engagement"
> = {
	name: "hit",
	label: "命中",
	rows: "当前 seek 条件在某段经历上的单条命中",
	columns: {
		experience_id: {
			type: "int",
			label: "段",
			meaning: "命中经历主键，等于 e.id",
		},
		person_id: { type: "text", label: "人员编号", meaning: "命中人员编号" },
		route: {
			type: "text",
			label: "命中来源",
			meaning:
				"命中来源类型：role（公司内任职）、title（外部岗位）、skill（抽取能力词）、description（简历原文）",
			values: "enum",
			says: {
				role: "任职记录",
				title: "岗位",
				skill: "技能",
				description: "简历原文",
			},
		},
		phrase: {
			type: "text",
			label: "能力词",
			meaning: "命中的能力词原文（仅 skill 类型非空）",
		},
		engagement: {
			type: "text",
			label: "投入",
			meaning: "能力词投入深度：主导、做过、提到（仅 skill 类型非空）",
			values: "enum",
		},
	},
	notes: [
		"hit 表示正则召回的候选段。带 criterion 的条件，命中的段随后按需核验：must 与 boost 的候选段在核验前照常计入，确认不符的降到后面；带 criterion 的 exclude 不把人移出名单，确认踩中才标为不符并排到最后。不带 criterion 的 exclude 命中即排除。",
		"seek.patterns 为空时每段经历生成一行，route 为默认登记来源（内部 role、外部 title）。",
		"同一经历段命中多条时，由执行外壳按段去重保留最优一条。",
	],
};

export const CATALOG: readonly CatalogRelation[] = [
	person,
	experience,
	education,
	rating,
	status,
	scale,
	touch,
	interview,
	interviewRound,
];

export function columnOf(relation: string, column: string) {
	const found = CATALOG.find((r) => r.name === relation);
	return found && Object.hasOwn(found.columns, column)
		? found.columns[column]
		: undefined;
}

export function rankOf(relation: string, column: string): string | null {
	const declared = columnOf(relation, column);
	return declared?.values === "ordinal" ? declared.rank : null;
}

function narrowed(r: CatalogRelation, modules: ModuleSet): CatalogRelation {
	const columns = Object.entries(r.columns).filter(([, c]) =>
		moduleActive(c.module, modules),
	);
	return columns.length === Object.keys(r.columns).length
		? r
		: { ...r, columns: Object.fromEntries(columns) };
}

/** 当前部署能查的关系与列；CATALOG 仍是全集，供条件说明解读历史条件。 */
export const activeCatalog: (modules: ModuleSet) => readonly CatalogRelation[] =
	cacheByModules((modules) =>
		CATALOG.filter((r) => moduleActive(r.module, modules)).map((r) =>
			narrowed(r, modules),
		),
	);

const ALIAS: Readonly<Record<string, string>> = {
	person: "；人的条件里别名是 p",
	experience: "；经历条件里别名是 e",
};

export function catalogText(modules: ModuleSet): string {
	const relation = (r: CatalogRelation, alias: string) =>
		[
			`${r.name}（${r.label}，一行是${r.rows}${alias}）`,
			...Object.entries(r.columns).map(
				([name, c]) =>
					`  ${name} ${c.type}：${c.label}。${c.meaning}${c.values === "ordinal" ? "（有高低）" : c.values === "enum" ? "（有限取值）" : ""}`,
			),
			...r.notes.map((n) => `  · ${n}`),
		].join("\n");
	return activeCatalog(modules)
		.flatMap((r) => [
			relation(r, ALIAS[r.name] ?? ""),
			...(r.name === experience.name
				? [relation(HIT, "；只在写了 seek 的经历条件里，别名是 h")]
				: []),
		])
		.join("\n\n");
}
