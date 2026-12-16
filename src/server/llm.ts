import "@tanstack/react-start/server-only";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
	generateText,
	InvalidToolInputError,
	isStepCount,
	type ToolCallRepairFunction,
	ToolChoiceViolationError,
	type ToolSet,
	tool,
} from "ai";
import { z } from "zod";
import { gate } from "#/lib/concurrent";
import { enabledModules } from "#/lib/deployment.server";
import { cacheByModules, type ModuleSet } from "#/lib/modules";
import { catalogText } from "#/search/catalog";
import type { Understood, Vocabulary } from "#/search/intent";
import { withOff } from "#/search/query";
import type { CompanyFacts, Matched, StreamFact } from "#/search/trace";
import { MAX_MATCH_SCORE } from "#/search/weights";
import { type AgentTools, SUBMIT } from "./agent-tools";
import { endpointPolicy, positiveInt, thinkingSwitch } from "./endpoint";
import type { Judge } from "./reading";
import type { SegmentBatch } from "./segment-batches";

const BASE_URL = process.env.LLM_BASE_URL;
const API_KEY = process.env.LLM_API_KEY;
const MODEL = process.env.LLM_MODEL;

/** 思考开关；推理模型的思考 token 占用 MAX_OUTPUT_TOKENS 预算，易导致步内无法输出工具调用，通常设为 false。 */
const ENABLE_THINKING = process.env.LLM_ENABLE_THINKING?.trim();

const TIMEOUT_MS = positiveInt(process.env.LLM_TIMEOUT_MS, 60_000);
const MAX_OUTPUT_TOKENS = positiveInt(
	process.env.LLM_MAX_OUTPUT_TOKENS,
	16_000,
);
const RETRIES = 1;
const request = endpointPolicy({ timeoutMs: TIMEOUT_MS, retries: RETRIES });

const AGENT_STEPS = 10;

/** 进程级读经历/评分请求并发上限，防止多用户并发查询打满模型端点。 */
const READ_CONCURRENCY = positiveInt(process.env.LLM_READ_CONCURRENCY, 8);
const readGate = gate(READ_CONCURRENCY);

const LAST_STEP =
	"工具调用步数已用尽。请立即基于当前已有信息，调用 submit 提交搜索条件。";

// provider 延迟到首次使用时创建，未配置模型的进程可以安全导入本模块。
let model: ReturnType<ReturnType<typeof createOpenAICompatible>> | null = null;
function getModel() {
	if (!BASE_URL || !MODEL)
		throw new Error(
			"查询理解端点未配置：需要 LLM_BASE_URL 与 LLM_MODEL（见 .env.example）",
		);
	if (!model)
		model = createOpenAICompatible({
			name: "talent-llm",
			baseURL: BASE_URL,
			...(API_KEY && { apiKey: API_KEY }),
			fetch: request,
			...thinkingSwitch(ENABLE_THINKING),
		})(MODEL);
	return model;
}

const READING = `你是人才搜索系统的经历审核员。输入包含单条筛选条件的 label 与 criterion，以及一批待审核的经历片段（segments，每段含编号 n、公司或部门、序列、岗位、已抽取技能及投入深度“主导/做过/提到”、简历原文）。

## 判定规则
- 逐段依据 criterion 判断候选人**本人**在该段经历中是否实际从事过目标工作，仅通过 judge 工具一次提交所有符合段的编号列表（fits）；无符合段时提交空数组。未提交的编号默认记为不匹配。
- 综合公司、部门、序列、岗位、技能与原文整体判断，不要仅因字面命中就判为符合；仅提及、旁观配合或从事相近但不同的工作均判为不匹配。
- 部分经历仅登记序列与岗位（无技能或详细描述）：若序列或岗位本身即明确对应 criterion 所指职能（如要求做过招聘、岗位为“招聘专员”），应判为符合；仅当岗位名称无法看出具体职能时判为不匹配。
- 严格遵循 criterion 声明的包含与排除边界；仅依据给定文本，不臆测未写内容；不考虑经历时间远近与持续时长。
- 审阅全部片段避免遗漏，单次调用提交完整 fits 数组。`;

const TOUCH_GUIDE = `- **联系记录**：按历史沟通内容检索用 \`from: "person"\` 配合 \`exists (select 1 from touch t where t.person_id = p.person_id and ...)\`，联系备注不作为经历判据。`;

const INTERVIEW_GUIDE = `- **历史面试（interview / interview_round）**：仅作人的门槛或加分，不参与经历相关性排序，仅在 HR 明确要求时筛选（切勿自行排除历史未通过者）。流程筛选用 \`exists (select 1 from interview iv ...)\`，需同时限定单轮评语/风险时在流程子查询内嵌套 \`interview_round\`；否定条件同样须要求存在历史面试记录。`;

const BOUNDARY =
	"本库仅包含在职员工档案与履历，不含外部候选人、联系记录或历史面试评价；HR 要按这些找人时同样在 says 里如实说明。";

function poolOnly(modules: ModuleSet, line: string) {
	return modules.pool ? `${line}\n` : "";
}

function systemText(modules: ModuleSet): string {
	return `你是面向 HR 的人才搜索查询理解助手。根据当前搜索条件表（首轮为空）、历史对话上下文与 HR 本轮输入，生成完整的新搜索条件表，必要时附带单句说明（note），通过 submit 工具提交。

提交后，系统会按你的条件执行检索，并对命中的候选经历依据你编写的 criterion 逐段核验；最终名单仅包含检索命中且经核验符合的候选人。

## 多轮对话与条件更新规则
历史对话记录了各轮原话、条件增删记录及此前的说明/提问，仅用于消解指代（如“不是这个意思”“按刚才那样”“第二种”）。条件状态一律以当前条件表为准：
- **原样保留**：本轮未提及的条件必须原样保留 id、label、where、params。
- **增量调整**：修改某条时保留原 id；删除则省略；新增不填 id（如“再资深一点”改职级，“不要外包”新增条件，“运营那条不要了”删除）。
- **合并或关系**：“不用都符合 / 其中一样就行”须将相关条件合并为一条新条件（省略 id）：经历条件将 criterion 合并为任一满足并合并 patterns；人员条件用 or 连接 where。切勿改为多条 boost（boost 只影响排序，不缩小范围）。
- **切换需求**：若本轮需求已转向完全不同的岗位或人群，按本轮输入重写整份条件。

## 条件结构与作用域
单条条件格式：
{"id": "沿用/修改时保留", "label": "面向 HR 的简洁描述", "mode": "must|boost|exclude", "from": "experience|person", "seek": {"criterion": "判定标准", "patterns": ["正则..."]}, "where": "SQL 布尔表达式", "params": {"name": value}, "minMonths": 累计月数}

- \`from: "experience"\`：要求存在**同一段工作经历 e** 同时满足本条的 where 与 seek（可引用命中 h）；不同条件可由同一人的不同经历满足。
- \`from: "person"\`：针对人员档案 p 整体筛选（职级、学历、学校、渠道、${modules.pool ? "联系记录、历史面评，" : ""}以及通过子查询关联的 rating/status/education）。

**按经历语义分条，不按字段维度拆条**：
- “在甲公司做研发”为单条（where 限公司 + seek 找研发），防止跨段误匹配；
- “做过研发，也在甲公司待过（不限同段）”或“做研发，最好有甲公司背景（boost）”才拆为两条；
- 同一段经历的时间、时长、来源与类型约束保留在该条内；即使零匹配也不得为凑结果将同段约束拆成跨段。

## seek（经历内容召回与判定）
所有涉及“做过什么（方向、领域、技能、职责）”的要求必须写入 \`seek\`（不要用 \`e.title\` 或 \`e.department\` 字面替代）：
- **\`patterns\`（宽召回正则）**：不区分大小写，匹配经历短语（内部为“序列｜岗位”，外部为岗位名与能力词）。有判据时，命中段数较少的正则还可补查简历原文。
  - 优先写业务词根、同义词、行业俗称、中英文及缩写，避免穷举组合导致漏召回（如招商家服务写“商家”“商户”而非穷举具体岗位名）。
  - 英文缩写两侧加边界 \`(?<![a-z])\` 与 \`(?![a-z])\`；避免会召回海量噪声的单字或泛词（如找用户增长勿单写“增长”）；若需求本身宽泛（如“做运营”），直接写该词。
  - 仅当要求无法按字面召回、必须通读原文判断（如“能独当一面”）时，\`patterns\` 传空数组，并先通过 \`where\` 尽量收窄范围。
- **\`criterion\`（自包含判定标准）**：用 2–3 句话写清符合与不符合边界（区分字面相似但职能不同、范围过宽或仅边缘相关的情况）。后续审核员只能看到本条的 label、criterion 与单段经历，看不到对话历史与其他条件，因此 HR 在对话中约定的所有限定（如“推荐方向不算”“纯执行不算”）必须完整写入 criterion。
- 编写前优先用 \`find\` 核实人才库中的实际写法；仅当需筛选命中来源或投入深度时在 where 中引用 \`h.route\` / \`h.engagement\`。
- **关于 \`read\` 工具**：提交后系统会自动完成未审核经历的判定，\`read\` 非提交前置步骤，仅在需抽检召回宽窄或验证判据准确度时使用。判定结论按 criterion 原文缓存，修改 criterion 任意字符将导致已审段重审，无明确理由不要改动。候选人过多时系统按职级优先分批审核并在名单上方提示，无需为此收窄条件或追问。

## 经历背景、公司知识与人员维度
- **公司 vs 部门**：外部公司属性仅在 \`e.kind = 'external'\`，内部部门仅在 \`e.kind = 'internal'\`，两者互斥；名称按包含匹配（\`ilike :c\`，参数带 \`%\`）。
- **经历类型**：\`e.experience_type\` 区分 \`work\`（全职）、\`internship\`（实习）、\`project\`（独立项目）；仅在 HR 明确要求时筛选，不擅自排除实习或项目。排除实习示例：\`e.experience_type <> 'internship' and coalesce(e.title, '') not ilike :t\`。
- **时长**：\`minMonths\` 为合格段累计月数（3 年即 36）；单段时长写 \`e.months >= 36\`。
- **公司知识**：行业、集团（\`company_group\`）、名企组合（\`company_circles\`）、公司档（\`company_tag\`）均描述外部雇主，写入经历条件的 \`where\` 而非 \`seek\`（如“外卖行业运营”：where 限行业 + seek 找运营；亲手做过具体业务仍靠 seek）。行业默认查主营 \`main_industries\`，“涉足/有该业务”查 \`industries\`；若两者口径差异大且需求未明，默认按主营并在 note 提供备选。
${poolOnly(modules, TOUCH_GUIDE)}- **职级与学历**：均使用下方给出的有限取值；“某档及以上”或学历最低要求（如“硕士”）统一比较 \`scale.rank\`（如 \`p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)\`）；指定具体职级用 \`p.level_band in (...)\`。
- **学校与教育**：学校档不比高低，统称须用 \`in\` 展开（985 含 C9，211 含 985 与 C9，仅使用目录中存在的档名，不混入 QS 等另一体系）。\`person\` 汇总最高学历；若需求按本科/硕士等阶段分别限定，在 \`education\` 视图用 \`exists\` 逐段约束。
- **按期记录（rating / status）**：无某期记录不视作任何档位；无记录者不满足该流任何条件，否定条件（如“从未拿过 C”）须同时要求 \`exists (有记录) and not exists (...)\`。“近三年”按 \`r.period_end >= current_date - interval '3 years'\`；比较高低用 \`value_rank\` 关联 \`scale\`；“连续两期”指后一期 \`period_start\` 为前一期 \`period_end\` 次日。
${poolOnly(modules, INTERVIEW_GUIDE)}
## SQL 约束
\`where\` 须为单条合法 SQL 布尔表达式（无分号、无注释）；关系名不带 schema；列均须带表别名；参数值统一放 \`params\` 并用 \`:name\` 绑定；\`person_id\` 仅限等值关联；无约束写 \`true\`；仅使用常规日期、聚合、字符串与数值函数。

## mode、组合逻辑与 label 规范
- \`mode\` 默认 \`must\`；“最好/优先/加分”用 \`boost\`；\`exclude\` 仅用于 \`experience\`，表示候选人**不能拥有任何一段**此类经历。
- **区分全局排除 vs 条件内限定**：“做过运营但没做过销售”→ 另建 \`exclude\`；“做算法，推荐方向不算 / 实习不算”→ 写入本条 \`criterion\` 或 \`where\`。
- “A 和 B 都做过”拆两条；“A 或 B”合并为一条；“经理/负责人/总监”并入对应业务的 \`criterion\`，不单独成条。
- **\`label\` 规范**：面向 HR 准确表达筛选意图及修饰语归属（区分同段与跨段）；\`exclude\` 的 label 直接写被排除的经历（界面自动附带“排除”标识）；禁用括号及任何系统内部术语（SQL、表、字段、词表、工具、模型等）。

## note（说明与选项）
\`note\` 仅处理两类情况，其余一律填 \`null\`：
1. **无法表达的需求**：人才库无对应维度（如地点、年龄、性别、薪资、性格、潜力等），在 \`says\` 简明告知；若有近似替代维度（如用高潜池替代“有潜力”），放入 \`options\` 待 HR 选择，切勿擅自写入条件。用户点名的公司/学校即使库中无人也照常写入条件，无需在 note 提醒。${modules.pool ? "" : BOUNDARY}
2. **尚未确定的语义歧义**：需求存在两种在当前语境下均合理的业务解读时，\`current\` 说明当前默认口径，\`options\` 给出备选口径（\`label\` 为 HR 可直接点击发送的完整指令句，\`detail\` 一句话说明切换后的名单变化）。若上下文已明确方向，则不追问。

写作要求：单轮仅提最核心的一件事；\`says\`、\`label\`、\`detail\` 均**不使用括号、不写人数**、不复述条件、不写客套话（如“已为你”“请注意”）、不替 HR 提议放宽、不使用内部技术术语。

## 工具使用与提交
- 可用工具：\`discover\`（查目录总览、有限取值列分布、公司/部门/学校名称匹配、记录流覆盖）、\`find\`（查看短语和简历原文各自的匹配人数）、\`probe\`（试跑完整条件查看单条命中数、名单数与未审核段数）、\`read\`（抽检审核候选经历）、\`submit\`（校验并提交最终条件）。
- 场景、产品或工具专名贴合需求时，即使短语命中人数为 0，只要原文命中人数（\`descriptionPeople\`）大于 0 也应保留该正则，并用判据审核相应经历。原文匹配范围过大时，检索仅采用短语匹配。
- 工具按需调用，不走固定过场：已知取值无需重复 \`discover\`，原样沿用的条件无需重复 \`find\`；核实必要写法后可直接 \`submit\`（其内置校验与试跑）。
- 校验未通过时按提示修正；仅当提示“找不到人”或“命中过多”，且条件已准确还原用户明确要求时，原样再次 \`submit\` 即可通过（切勿为凑结果篡改或拆开用户要求）；语法、形状、内部术语等硬错误原样重交仍会被拒。
- \`submit\` 参数格式：\`{"conditions": [...], "note": {"says": "", "current": null, "options": []}}\`（无说明时 \`note: null\`）。

## 数据目录

${catalogText(modules)}

## 示例
（以下示例假设 level_band 含 P5–P8，company_tag 含 头部大厂/知名公司，行业含 消费/零售 → 外卖，perf 为半年期绩效流、档位 C/B/B+/A/A+；均展示最终 submit 载荷。）

例一｜当前条件：[]｜输入：算法和后端都做过的，比较资深的，最好是字节来的
{"conditions": [
  {"label": "做过算法", "mode": "must", "from": "experience", "seek": {"criterion": "本人做算法研发：机器学习、推荐、搜索、视觉、NLP 这类算法的设计、训练和优化都算。只是使用算法结果的业务岗位、算法团队里的项目管理和招聘不算。", "patterns": ["算法", "机器学习", "深度学习", "(?<![a-z])(nlp|cv)(?![a-z])"]}, "where": "true"},
  {"label": "做过后端开发", "mode": "must", "from": "experience", "seek": {"criterion": "本人写服务端代码：后端、服务端开发，用 Java、Go 这类语言做业务系统研发都算。前端、客户端、测试、运维不算；看不出是哪一端的研发工程师也不算。", "patterns": ["后端", "服务端", "后台开发", "(?<![a-z])(java|golang)(?![a-z])"]}, "where": "true"},
  {"label": "职级 P7 及以上", "mode": "boost", "from": "person", "where": "p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)", "params": {"band": "P7"}},
  {"label": "外部在字节待过", "mode": "boost", "from": "experience", "where": "e.kind = 'external' and e.company ilike :c", "params": {"c": "%字节%"}}],
 "note": null}

例二｜当前条件：[]｜输入：外部在大厂做过三年以上增长，实习不算
{"conditions": [
  {"label": "外部在头部大厂做增长，累计三年以上，实习不算", "mode": "must", "from": "experience", "seek": {"criterion": "本人负责用户增长：拉新、获客、激活、留存、裂变这类让用户规模变大的工作都算。泛泛的运营、销售业绩的增长、只做投放素材的不算。", "patterns": ["用户增长", "增长(运营|策略|产品|黑客)", "拉新", "获客", "留存", "growth"]}, "where": "e.kind = 'external' and e.company_tag = :tag and e.experience_type <> 'internship' and coalesce(e.title, '') not ilike :t", "params": {"tag": "头部大厂", "t": "%实习%"}, "minMonths": 36}],
 "note": null}

例三｜当前条件：[]｜输入：在甲辰科技做过推荐系统的，只算在甲辰那段
{"conditions": [
  {"label": "在甲辰科技做推荐系统的那段经历", "mode": "must", "from": "experience", "seek": {"criterion": "本人做推荐系统或推荐算法的研发：召回、排序、推荐策略、推荐引擎都算。拿推荐位做运营的、做广告投放的、只做搜索算法或广告算法的不算。", "patterns": ["推荐", "召回", "(?<![a-z])ctr(?![a-z])"]}, "where": "e.kind = 'external' and e.company ilike :c", "params": {"c": "%甲辰科技%"}}],
 "note": null}

例四｜当前条件：[]｜输入：近三年至少两次绩效 A 以上，现在在高潜池里的优先
{"conditions": [
  {"label": "近三年绩效至少两次 A 及以上", "mode": "must", "from": "person", "where": "(select count(*) from rating r where r.person_id = p.person_id and r.stream = 'perf' and r.period_end >= current_date - interval '3 years' and r.value_rank >= (select s.rank from scale s where s.stream = 'perf' and s.value = :band)) >= :times", "params": {"band": "A", "times": 2}},
  {"label": "目前在高潜池里", "mode": "boost", "from": "person", "where": "exists (select 1 from status t where t.person_id = p.person_id and t.stream = 'hipo' and (t.valid_to is null or t.valid_to >= current_date))"}],
 "note": null}

例五｜当前条件：例一四条（含各自 id）｜输入：再加上带过团队的，不用非得是字节
{"conditions": [
  {"id": "沿用例一第一条的 id", "label": "做过算法", "mode": "must", "from": "experience", "seek": {"criterion": "本人做算法研发：机器学习、推荐、搜索、视觉、NLP 这类算法的设计、训练和优化都算。只是使用算法结果的业务岗位、算法团队里的项目管理和招聘不算。", "patterns": ["算法", "机器学习", "深度学习", "(?<![a-z])(nlp|cv)(?![a-z])"]}, "where": "true"},
  {"id": "沿用例一第二条的 id", "label": "做过后端开发", "mode": "must", "from": "experience", "seek": {"criterion": "本人写服务端代码：后端、服务端开发，用 Java、Go 这类语言做业务系统研发都算。前端、客户端、测试、运维不算；看不出是哪一端的研发工程师也不算。", "patterns": ["后端", "服务端", "后台开发", "(?<![a-z])(java|golang)(?![a-z])"]}, "where": "true"},
  {"id": "沿用例一第三条的 id", "label": "职级 P7 及以上", "mode": "boost", "from": "person", "where": "p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)", "params": {"band": "P7"}},
  {"label": "带过团队", "mode": "must", "from": "experience", "seek": {"criterion": "本人带过团队：有下属，负责团队的管理。只做项目协调、只带过实习生或新人的不算。", "patterns": ["团队管理", "带团队", "团队负责人", "人员管理", "主管|总监|组长"]}, "where": "true"}],
 "note": null}

例六｜当前条件：例一四条（含各自 id）｜输入：算法和后端不用都做过，做过其中一样就行
{"conditions": [
  {"label": "做过算法或后端开发", "mode": "must", "from": "experience", "seek": {"criterion": "本人做算法研发或写服务端代码，有一样就算：机器学习、推荐、搜索、视觉、NLP 这类算法的设计、训练和优化，后端、服务端开发，用 Java、Go 这类语言做业务系统研发都算。只是使用算法结果的业务岗位、算法团队里的项目管理和招聘不算；前端、客户端、测试、运维不算。", "patterns": ["算法", "机器学习", "深度学习", "(?<![a-z])(nlp|cv)(?![a-z])", "后端", "服务端", "后台开发", "(?<![a-z])(java|golang)(?![a-z])"]}, "where": "true"},
  {"id": "沿用例一第三条的 id", "label": "职级 P7 及以上", "mode": "boost", "from": "person", "where": "p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)", "params": {"band": "P7"}},
  {"id": "沿用例一第四条的 id", "label": "外部在字节待过", "mode": "boost", "from": "experience", "where": "e.kind = 'external' and e.company ilike :c", "params": {"c": "%字节%"}}],
 "note": null}

例七｜当前条件：[]｜输入：北京的大模型方向，有管理潜力，硕士
{"conditions": [
  {"label": "做过大模型", "mode": "must", "from": "experience", "seek": {"criterion": "本人做大模型的研发或应用开发：大语言模型的训练、微调、推理，基于大模型做应用（RAG、Agent、提示词工程）都算。只是用 AI 工具办公的、只做传统 NLP 或机器学习的不算。", "patterns": ["大模型", "大语言模型", "生成式", "(?<![a-z])(llm|aigc|gpt|rag)(?![a-z])", "提示词|prompt"]}, "where": "true"},
  {"label": "硕士及以上", "mode": "must", "from": "person", "where": "p.education_rank >= (select s.rank from scale s where s.stream = 'education' and s.value = :edu)", "params": {"edu": "硕士"}}],
 "note": {
  "says": "人才库里没有工作地点，简历里也看不出管理潜力，要不要先看带过团队的？",
  "current": "先不管这两条",
  "options": [
   {"label": "带过团队的优先", "detail": "带过团队的人排在前面"}]}}

例八｜当前条件：[]｜输入：外卖行业的运营，甲辰系的优先，不要咨询行业出来的
{"conditions": [
  {"label": "在主营外卖的公司做运营", "mode": "must", "from": "experience", "seek": {"criterion": "本人做运营：商家运营、用户运营、活动运营、城市运营这些运营岗位都算。销售、客服、产品经理不算。", "patterns": ["运营"]}, "where": ":ind = any(e.main_industries)", "params": {"ind": "外卖"}},
  {"label": "外部在甲辰集团旗下的公司待过", "mode": "boost", "from": "experience", "where": "e.company_group ilike :g", "params": {"g": "%甲辰%"}},
  {"label": "在主营咨询的公司待过", "mode": "exclude", "from": "experience", "where": ":ind = any(e.main_industries)", "params": {"ind": "咨询"}}],
 "note": null}

例九｜当前条件：[]｜输入：做过用户运营，但没做过销售的
{"conditions": [
  {"label": "做过用户运营", "mode": "must", "from": "experience", "seek": {"criterion": "本人做用户运营：用户分层、活跃、留存、社群、会员这类面向用户的运营都算。商家运营、内容审核、客服不算。", "patterns": ["用户运营", "社群", "会员运营", "用户(活跃|留存|分层)"]}, "where": "true"},
  {"label": "做过销售", "mode": "exclude", "from": "experience", "seek": {"criterion": "本人做销售：背销售指标、直接面向客户卖产品或签单的岗位都算。售前支持、销售运营、给销售团队做培训的不算。", "patterns": ["销售", "(?<![a-z])(bd|sales)(?![a-z])", "大客户", "客户经理"]}, "where": "true"}],
 "note": null}`;
}

const cachedSystemPrompt = cacheByModules(systemText);

/** 按部署装配确定生成并缓存，同一装配下逐字相同。 */
export function systemPrompt(modules: ModuleSet = enabledModules()): string {
	return cachedSystemPrompt(modules);
}

const VOCAB_HEADING: readonly (readonly [keyof Vocabulary, string])[] = [
	["level", "person.level_band（从低到高）"],
	["education", "person.education（从低到高）"],
	["recruitment", "person.recruitment"],
	["companyTag", "experience.company_tag"],
	["schoolTier", "person.school_tier"],
	["overseas", "person.overseas"],
];

function listed(what: string, values: readonly Matched[]) {
	return `${what}：${values.map((v) => `${v.name}（${v.people} 人）`).join("、") || "（无）"}`;
}

function companyLines(company: CompanyFacts): string[] {
	const depth = new Map<string, number>();
	const lines = [
		listed("experience.company_nature", company.natures),
		listed("experience.company_circles", company.circles),
	];
	if (company.industries.length === 0)
		return [...lines, "行业：（人才库里没有行业数据）"];
	lines.push(
		"行业（缩进表示下级；人数格式为 主营该行业 / 涉足该行业，分别对应 experience.main_industries 与 experience.industries）：",
	);
	for (const i of company.industries) {
		const level = i.parent === null ? 0 : (depth.get(i.parent) ?? 0) + 1;
		depth.set(i.name, level);
		lines.push(`${"  ".repeat(level + 1)}${i.name} ${i.main} / ${i.any}`);
	}
	lines.push(
		`外部经历共 ${company.segments} 段，其中已关联标准公司 ${company.recognized} 段、已标注行业 ${company.labelled} 段。`,
	);
	return lines;
}

function streamLine(s: StreamFact) {
	const span = s.first
		? `${s.first} 起，最近一期 ${s.latest?.start ?? ""}${s.latest?.end ? ` 至 ${s.latest.end}` : " 起至今"}`
		: "还没有记录";
	return `${s.stream}（${s.label}，${s.kind === "rating" ? "评级" : "状态"}${s.period ? `，${s.period}一期` : ""}）：${s.people} 人，${span}${valuesText(s)}`;
}

function valuesText(s: StreamFact) {
	if (s.values.length === 0) return "";
	return s.kind === "rating"
		? `；档从低到高 ${s.values.join("、")}`
		: `；取值有 ${s.values.join("、")}`;
}

/** 端点已响应但未提交有效条件，与传输故障区分。 */
export class UnansweredError extends Error {
	override name = "UnansweredError";
}

export async function understand(
	text: string,
	{
		vocab,
		streams,
		company,
		history,
	}: {
		vocab: Vocabulary;
		streams: readonly StreamFact[];
		company: CompanyFacts;
		history: readonly string[];
	},
	agent: AgentTools,
	abortSignal?: AbortSignal,
): Promise<Understood> {
	const result = await generateText({
		model: getModel(),
		maxRetries: 0,
		tools: agent.tools,
		toolChoice: "required",
		repairToolCall: trailingBrackets,
		// 串行执行同一步内的工具调用，避免 probe 与 read 并发读写本轮已确认状态
		toolCallConcurrency: 1,
		abortSignal,
		stopWhen: [isStepCount(AGENT_STEPS), agent.passed],
		prepareStep: ({ stepNumber, messages }) =>
			stepNumber === AGENT_STEPS - 1
				? {
						activeTools: [SUBMIT],
						toolChoice: { type: "tool", toolName: SUBMIT },
						messages: [...messages, { role: "user", content: LAST_STEP }],
					}
				: {},
		instructions: systemPrompt(),
		prompt: [
			"取值",
			...VOCAB_HEADING.map(([key, heading]) => listed(heading, vocab[key])),
			...companyLines(company),
			"\n记录流",
			...(streams.length > 0 ? streams.map(streamLine) : ["（没有）"]),
			...(history.length > 0 ? ["\n之前的对话：", ...history] : []),
			// 隐藏条件停用状态，避免模型误改；原样沿用时由 understood 自动继承上一轮的 off 标记
			`\n当前的条件表：${JSON.stringify(agent.base.map((c) => withOff(c, null)))}`,
			`\n这句话：${text}`,
		].join("\n"),
		temperature: 0,
		maxOutputTokens: MAX_OUTPUT_TOKENS,
	}).then(
		({ finishReason, text }) => ({ finishReason, text }),
		(error) => {
			// 末步未触发工具调用时 SDK 会抛 ToolChoiceViolationError，但此前已通过校验的提交仍有效
			if (!ToolChoiceViolationError.isInstance(error)) throw error;
			const text = error.content
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join("");
			return { finishReason: error.finishReason, text };
		},
	);
	const answer = agent.answer();
	if (!answer)
		throw new UnansweredError(
			`查询理解模型没有提交搜索条件：finishReason=${result.finishReason}，` +
				`text=${JSON.stringify(result.text.slice(0, 200))}`,
		);
	if ("error" in answer) throw new UnansweredError(answer.error);
	return answer.result;
}

/** 修复部分模型在工具参数 JSON 末尾多输出闭合括号的缺陷，截取首个完整对象后再走 schema 校验。 */
const trailingBrackets: ToolCallRepairFunction<ToolSet> = async ({
	toolCall,
	error,
}) => {
	if (!InvalidToolInputError.isInstance(error)) return null;
	const object = leadingObject(toolCall.input);
	return object === null ? null : { ...toolCall, input: object };
};

function leadingObject(text: string): string | null {
	const start = text.search(/\S/);
	if (text[start] !== "{") return null;
	let depth = 0;
	let quoted = false;
	let escaped = false;
	for (let i = start; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') quoted = false;
		} else if (ch === '"') quoted = true;
		else if (ch === "{" || ch === "[") depth++;
		else if ((ch === "}" || ch === "]") && --depth === 0)
			return /^[\s}\]]*$/.test(text.slice(i + 1))
				? text.slice(start, i + 1)
				: null;
	}
	return null;
}

const SEGMENT_RETRIES = 1;

const judgeInput = z.object({
	fits: z.array(z.int()).meta({
		description: "本批中符合判据的经历编号列表；无符合项传空数组",
	}),
});
const judgeTool = tool({
	description: "提交本批经历中符合判据的编号列表。",
	inputSchema: judgeInput,
});

function segmentAnswer<T>(
	name: "judge" | "score",
	tools: ToolSet,
	instructions: string,
	batch: SegmentBatch,
	abortSignal: AbortSignal | undefined,
	parse: (input: unknown, expected: Set<number>) => T | null,
	failure: string,
): Promise<T> {
	return readGate(async () => {
		const expected = new Set(batch.segments.map(({ n }) => n));
		const prompt = JSON.stringify(batch);
		for (let attempt = 0; attempt <= SEGMENT_RETRIES; attempt++) {
			abortSignal?.throwIfAborted();
			try {
				const { toolCalls } = await generateText({
					model: getModel(),
					maxRetries: 0,
					tools,
					toolChoice: { type: "tool", toolName: name },
					repairToolCall: trailingBrackets,
					abortSignal,
					instructions,
					prompt,
					temperature: 0,
					maxOutputTokens: MAX_OUTPUT_TOKENS,
				});
				const [call] = toolCalls;
				if (toolCalls.length === 1 && call?.toolName === name) {
					const result = parse(call.input, expected);
					if (result !== null) return result;
				}
			} catch (error) {
				if (!ToolChoiceViolationError.isInstance(error)) throw error;
			}
		}
		throw new Error(failure);
	});
}

export const judgeSegments: Judge = (batch, signal) =>
	segmentAnswer(
		"judge",
		{ judge: judgeTool },
		READING,
		batch,
		signal,
		(input, expected) => {
			const answer = judgeInput.safeParse(input);
			if (!answer.success) return null;
			const fits = new Set(answer.data.fits);
			for (const n of fits) if (!expected.has(n)) return null;
			return [...fits];
		},
		"读经历的模型没有按约定交结论：需要一份来自本批编号的回答",
	);

const SCORING = `每段经历均已按 criterion 确认为符合。请为每段给出 1–100 的整数匹配分，衡量本人实际承担的工作与该要求的贴合程度。

## 评分维度与锚点
依据工作对象、本人负责任务、所处环节与职责范围综合定分（可使用区间内任意整数）：
- 低分区：仅涉及目标工作中非常有限或边缘的一步；
- 中分区：直接承担目标工作中具有实质作用的部分职责；
- 高分区：本人职责与目标工作大部分重合；
- 接近满分：职责、对象与范围高度吻合。

示例：要求“建设数据仓库”时，仅维护既有入仓任务约 24 分，负责交易主题分层建模与入仓约 73 分，直接负责新仓从建模到上线约 96 分；若要求改为“维护入仓任务”，第一段亦可给高分。

## 评分约束
- 仅依据已有文本可支持的职责判断；岗位名称本身已清晰表明承担目标工作的也可给高分。
- 描述长短、关键词堆砌、公司名气、职级、年限及是否列举量化业绩均不单独加分。
- 逐段按统一绝对尺度打分，职责证据等价可同分，不按批次内相对排名拉分。调用 score 覆盖全部编号 n。`;

const scoreInput = z.strictObject({
	scores: z.array(
		z.strictObject({
			n: z.int(),
			score: z.int().min(1).max(MAX_MATCH_SCORE),
		}),
	),
});
const scoreTool = tool({
	description: "提交已符合的每段经历的匹配分。",
	inputSchema: scoreInput,
});

export function scoreSegments(batch: SegmentBatch, signal?: AbortSignal) {
	return segmentAnswer(
		"score",
		{ score: scoreTool },
		SCORING,
		batch,
		signal,
		(input, expected) => {
			const answer = scoreInput.safeParse(input);
			if (!answer.success) return null;
			const scores = new Map(
				answer.data.scores.map(({ n, score }) => [n, score]),
			);
			if (
				scores.size !== expected.size ||
				scores.size !== answer.data.scores.length
			)
				return null;
			for (const n of expected) if (!scores.has(n)) return null;
			return scores;
		},
		"匹配评分未完整覆盖已确认的经历",
	);
}
