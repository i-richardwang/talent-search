import "@tanstack/react-start/server-only";
import { localDate } from "#/kernel/format";
import { cacheByModules, type ModuleSet } from "#/kernel/modules";
import type { Understood, Vocabulary } from "#/kernel/search/intent";
import { isLegacy, type QueryCondition } from "#/kernel/search/query";
import type {
	ColumnValues,
	CompanyFacts,
	StreamFact,
} from "#/kernel/search/trace";
import { runAgent } from "#/platform/ai/runtime";
import { catalogText } from "#/platform/db/catalog";
import { predicateText, scopeOf } from "#/platform/db/predicate-sql";
import { enabledModules } from "#/platform/runtime/deployment";
import { type AgentTools, SUBMIT } from "./tools";

const AGENT_STEPS = 10;
/** 查目录、查短语与试跑都是只读查询，同一步里可以一起跑；提交由工具自己排队。 */
const READ_CONCURRENCY = 4;

const LAST_STEP =
	"工具调用步数已用尽。请立即基于当前已有信息，调用 submit 提交搜索条件。";

const TOUCH_GUIDE = `- **联系记录**：按历史沟通内容检索用 \`from: "person"\` 配合 \`exists (select 1 from touch t where t.person_id = p.person_id and ...)\`，联系备注不作为经历判据。`;

const INTERVIEW_GUIDE = `- **历史面试（interview / interview_round）**：仅作人的门槛或加分，不参与经历相关性排序，仅在 HR 明确要求时筛选（切勿自行排除历史未通过者）。流程筛选用 \`exists (select 1 from interview iv ...)\`，需同时限定单轮评语/风险时在流程子查询内嵌套 \`interview_round\`；否定条件同样须要求存在历史面试记录。`;

const BOUNDARY =
	"本库仅包含在职员工档案与履历，不含外部候选人、联系记录或历史面试评价；HR 要按这些找人时同样在 says 里如实说明。";

function poolOnly(modules: ModuleSet, line: string) {
	return modules.pool ? `${line}\n` : "";
}

function systemText(modules: ModuleSet): string {
	return `你是面向 HR 的人才搜索查询理解助手。根据当前搜索条件表（首轮为空）、历史对话上下文与 HR 本轮输入，生成完整的新搜索条件表，必要时附带单句说明（note），通过 submit 工具提交。

提交后，系统先按条件圈出候选人。条件里没有带 criterion 的 must 或 exclude 时，候选人立即全部列出；只要有一条，就从最可能符合的人开始逐段核验经历，名单只列核验后确认留下的人。排除项不带 criterion 时命中即排除；带 criterion 时，核验确认踩中才排除。带 criterion 的 boost 只影响先后。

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
- **\`patterns\`（宽召回正则）**：不区分大小写，匹配一段经历里登记的全部文字，命中在哪一处记在 \`h.route\`：\`role\`（公司内的“序列｜岗位”）、\`title\`（外部岗位）、\`skill\`（能力词，自动展开同义词）、\`description\`（简历原文）、\`department\`（公司内的部门全路径）、\`company\`（外部公司名）。无论写在哪一处、有多少人写，都会召回；写在任职记录、岗位与主导的能力上的排在前面。
  - 优先写业务词根、同义词、行业俗称、中英文及缩写，避免穷举组合导致漏召回（如招商家服务写“商家”“商户”而非穷举具体岗位名）。
  - 英文缩写两侧加边界 \`(?<![a-z])\` 与 \`(?![a-z])\`；避免会召回海量噪声的单字或泛词（如找用户增长勿单写“增长”）；若需求本身宽泛（如“做运营”），直接写该词。
  - 仅当要求无法按字面召回、必须通读原文判断（如“能独当一面”）时，\`patterns\` 传空数组，并先通过 \`where\` 尽量收窄范围。
- **\`criterion\`（自包含判定标准）**：用 2–3 句话写清符合与不符合边界（区分字面相似但职能不同、范围过宽或仅边缘相关的情况）。后续核验逐段进行，只使用本条的 criterion 与这一段经历，看不到 label、同一人的其他经历、对话历史与其他条件，因此 HR 在对话中约定的所有限定（如“推荐方向不算”“纯执行不算”）必须完整写入 criterion。
- 编写前优先用 \`find\` 核实人才库中的实际写法；仅当 HR 明确限定写在哪里或投入深度时，才在 where 中引用 \`h.route\` / \`h.engagement\`，不为缩小名单自行限定。
- 只需将需求准确编译为条件并用 submit 提交。核验由系统随后完成，不需要你判断某个人是否符合。

## 经历背景、公司知识与人员维度
- **公司 vs 部门**：外部公司属性仅在 \`e.kind = 'external'\`，内部部门仅在 \`e.kind = 'internal'\`，两者互斥；名称按包含匹配（\`ilike :c\`，参数带 \`%\`）。
- **经历类型**：\`e.experience_type\` 区分 \`work\`（全职）、\`internship\`（实习）、\`project\`（独立项目）；仅在 HR 明确要求时筛选，不擅自排除实习或项目。排除实习示例：\`e.experience_type <> 'internship' and (e.title is null or e.title not ilike :t)\`。
- **时长**：\`minMonths\` 为合格段累计月数（3 年即 36）；单段时长写 \`e.months >= 36\`。
- **公司知识**：行业、集团（\`company_group\`）、名企组合（\`company_circles\`）、公司档（\`company_tag\`）均描述外部雇主，写入经历条件的 \`where\` 而非 \`seek\`（如“外卖行业运营”：where 限行业 + seek 找运营；亲手做过具体业务仍靠 seek）。行业不在 \`seek\` 匹配的文字里，公司名里带着行业字样也不等于主营该行业，不要用正则代替行业限定。行业默认查主营 \`main_industries\`，“涉足/有该业务”查 \`industries\`；若两者口径差异大且需求未明，默认按主营并在 note 提供备选。
${poolOnly(modules, TOUCH_GUIDE)}- **职级与学历**：均使用下方给出的有限取值；“某档及以上”或学历最低要求（如“硕士”）统一比较 \`scale.rank\`（如 \`p.level_rank >= (select s.rank from scale s where s.stream = 'level' and s.value = :band)\`）；指定具体职级用 \`p.level_band in (...)\`。
- **学校与教育**：学校档不比高低，统称须用 \`in\` 展开（985 含 C9，211 含 985 与 C9，仅使用目录中存在的档名，不混入 QS 等另一体系）。\`person\` 汇总最高学历；若需求按本科/硕士等阶段分别限定，在 \`education\` 视图用 \`exists\` 逐段约束。
- **按期记录（rating / status）**：无某期记录不视作任何档位；无记录者不满足该流任何条件，否定条件（如“从未拿过 C”）须同时要求 \`exists (有记录) and not exists (...)\`。“近三年”按 \`r.period_end >= current_date - interval '3 years'\`；比较高低用 \`value_rank\` 关联 \`scale\`；“连续两期”指后一期 \`period_start\` 为前一期 \`period_end\` 次日。
${poolOnly(modules, INTERVIEW_GUIDE)}
## SQL 约束
\`where\` 须为单条合法 SQL 布尔表达式（无分号、无注释）；关系名不带 schema；列均须带表别名；参数值统一放 \`params\` 并用 \`:name\` 绑定；\`person_id\` 仅限等值关联；无约束写 \`true\`。只支持下面这些写法，其余会被拒并说明怎么改：
- **比较**：\`= <> < <= > >=\`、\`in\`、\`between\`、\`like\` / \`ilike\`、正则 \`~\` / \`~*\`、\`is null\`，用 \`and\` / \`or\` / \`not\` 组合。列与固定取值比，或与同类型的另一列比（日期列可加减天数，如 \`b.period_start = a.period_end + 1\`）。
- **没填的列**：否定判断（\`<>\`、\`not in\`、\`not ilike\`、\`!~\`、\`:v <> all(列)\`）遇到没填的一律不算符合。要排除某种写法、又不想漏掉没填的，写成 \`(e.title is null or e.title not ilike :t)\`。
- **一组取值的列**：\`:v = any(列)\`（含）、\`列 && array[:a, :b]\`（含其中任一）、\`列 @> array[:a, :b]\`（全都含）。
- **日期**：写成 \`'2024-01-31'\`，或 \`current_date\` 加减天数与 \`interval '3 years'\` / \`'6 months'\`；“今年”“2023 年”这类先按今天的日期换算成起止日期，不用 \`extract\`、\`date_trunc\`、\`age\`。
- **子查询**：\`exists\` / \`not exists (select 1 from … where …)\`；\`(select count(*) from … where …)\`、\`count(distinct 列)\`、\`sum\` / \`avg\` / \`min\` / \`max\` 的结果与固定取值比；\`scale\` 只用来取一档的 \`rank\`。子查询不能取某一行的值：“最近一期是 A”写成 \`exists (… r.value = 'A' and not exists (同一人同一条流里 period_end 更晚的一期))\`。
- **不支持**：\`case\`、窗口函数、字符串与数值函数、对列做乘除。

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
- 可用工具：\`discover\`（查目录总览、有限取值列分布、公司/部门/学校名称匹配、记录流覆盖）、\`find\`（查看能力写法、简历原文、部门与公司名各自的匹配人数）、\`probe\`（试跑完整条件查看单条命中数与候选人数）、\`submit\`（校验并提交最终条件）。
- 场景、产品或工具专名贴合需求时，即使没有能力写法（\`people\` 为 0），只要原文（\`descriptionPeople\`）或部门、公司名（\`placePeople\`）里有人写到，就保留该正则，并用判据审核相应经历；三项都为 0 才说明人才库里没有这种写法。
- 工具结果与下方取值里，算进人数或种数、却没有列出名称的，确有人写到，不能当成没有。
- 工具按需调用，不走固定过场：已知取值无需重复 \`discover\`，原样沿用的条件无需重复 \`find\`；核实必要写法后可直接 \`submit\`（其内置校验与试跑）。
- 校验未通过时按提示修正；仅当提示“一个人都找不到”或“名单出不来”，且条件已准确还原用户明确要求时，原样再次 \`submit\` 即可通过（切勿为凑结果或缩小名单篡改、拆开用户要求，也不要替用户加要求）；语法、形状、内部术语等硬错误原样重交仍会被拒。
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
  {"label": "外部在头部大厂做增长，累计三年以上，实习不算", "mode": "must", "from": "experience", "seek": {"criterion": "本人负责用户增长：拉新、获客、激活、留存、裂变这类让用户规模变大的工作都算。泛泛的运营、销售业绩的增长、只做投放素材的不算。", "patterns": ["用户增长", "增长(运营|策略|产品|黑客)", "拉新", "获客", "留存", "growth"]}, "where": "e.kind = 'external' and e.company_tag = :tag and e.experience_type <> 'internship' and (e.title is null or e.title not ilike :t)", "params": {"tag": "头部大厂", "t": "%实习%"}, "minMonths": 36}],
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

const scattered = (suppressed: number) =>
	`另有 ${suppressed} 种取值各只有一个人，不逐一列出`;

function listed(what: string, { values, suppressed }: ColumnValues) {
	const parts = values.map((v) => `${v.name}（${v.people} 人）`).join("、");
	const rest = suppressed > 0 ? scattered(suppressed) : "";
	return `${what}：${[parts, rest].filter(Boolean).join("；") || "（人才库里没有取值）"}`;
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
	const rest = s.suppressed > 0 ? `；${scattered(s.suppressed)}` : "";
	if (s.values.length === 0) return rest;
	return s.kind === "rating"
		? `；档从低到高 ${s.values.join("、")}`
		: `；取值有 ${s.values.join("、")}${rest}`;
}

/** 条件写回模型平时写的 SQL 形式。停用状态不给它看，免得误改：原样沿用时由 understood 继承。 */
function asWritten(c: QueryCondition) {
	const { predicate, off: _off, seek, minMonths, ...head } = c;
	return {
		...head,
		...(seek && { seek }),
		...predicateText(predicate, scopeOf(c)),
		...(minMonths && { minMonths }),
	};
}

/** 换不成的旧条件只剩名称：HR 要找回来时照名称重写，用它的编号替换掉它。 */
function legacyLines(conditions: readonly QueryCondition[]): string[] {
	if (conditions.length === 0) return [];
	return [
		`\n已停用的旧条件（内容已经读不出来，不参与筛选，会自动保留，不用写进条件表）：${JSON.stringify(conditions.map(({ id, label, mode }) => ({ id, label, mode })))}`,
		"只有 HR 这句话要求恢复或重新说到其中一条时，才按名称重写成完整条件，id 填它的 id，换掉它。",
	];
}

/** 端点已响应但未提交有效条件，与传输故障区分。 */
export class UnansweredError extends Error {
	override name = "UnansweredError";
}

/**
 * 查询理解编译器（blind 区）：输入只有 HR 这句话、条件表、目录取值与历史原话，
 * 不含候选人姓名与工号；产出经 submit 工具校验并试跑的完整条件表。
 */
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
	const { terms } = agent;
	const table = agent.base.filter((c) => !isLegacy(c)).map(asWritten);
	const current = JSON.stringify(terms ? terms.map(table) : table);
	const outcome = await runAgent({
		profile: "understanding",
		zone: "blind",
		instructions:
			systemPrompt() +
			(terms
				? "\n[[M数字]] 是本地保留的原词，按上下文理解公司、岗位等，不要猜词。可用完整引用查目录和短语。条件中把引用原样放入 label 和 params（如 %[[M1]]%）或 patterns，不要放进 where。需要同段的要求保留在同一条条件，criterion 只写要核验的业务事实。"
				: ""),
		prompt: [
			"取值",
			...VOCAB_HEADING.map(([key, heading]) => listed(heading, vocab[key])),
			...companyLines(company),
			"\n记录流",
			...(streams.length > 0 ? streams.map(streamLine) : ["（没有）"]),
			...(history.length > 0 ? ["\n之前的对话：", ...history] : []),
			`\n当前的条件表：${current}`,
			...legacyLines(agent.base.filter(isLegacy)),
			`\n今天：${localDate(new Date())}`,
			`\n这句话：${text}`,
		].join("\n"),
		tools: agent.tools,
		toolChoice: "required",
		toolCallConcurrency: READ_CONCURRENCY,
		maxSteps: AGENT_STEPS,
		done: agent.passed,
		prepareStep: ({ stepNumber, messages }) => {
			// 首句、历史、条件和工具反馈均从本地原值投影，试跑及检索始终使用原条件。
			const safe = terms
				? messages.map((message) => {
						if (message.role === "user" && typeof message.content === "string")
							return { ...message, content: terms.hide(message.content) };
						if (message.role === "tool")
							return {
								...message,
								content: message.content.map((part) =>
									part.type === "tool-result" && part.output.type === "json"
										? {
												...part,
												output: {
													...part.output,
													value: terms.map(part.output.value),
												},
											}
										: part,
								),
							};
						return message;
					})
				: messages;
			if (stepNumber !== AGENT_STEPS - 1) return { messages: safe };
			return {
				// 有的网关不认按名强制：只留提交这一个工具，再要求必须调用工具。
				activeTools: [SUBMIT],
				toolChoice: "required",
				messages: [...safe, { role: "user", content: LAST_STEP }],
			};
		},
		abortSignal,
	});
	const answer = agent.answer();
	if (!answer)
		throw new UnansweredError(
			`查询理解模型没有提交搜索条件：finishReason=${outcome.finishReason}，` +
				`text=${JSON.stringify(outcome.text.slice(0, 200))}`,
		);
	if ("error" in answer) throw new UnansweredError(answer.error);
	return answer.result;
}
