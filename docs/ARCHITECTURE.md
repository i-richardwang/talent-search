# 系统架构

`talent-search` 是一套基于单一代码库、单一 PostgreSQL 17 实例与版本化 SQL 迁移的人才检索与寻访协作系统。

整套系统围绕一条统一哲学构建：**让模型做编译器，让确定性引擎做执行器。** 在此之上，全系统的复杂业务被正交收敛为 **6 个一等原语**，由**零例外五层单向依赖**、**浏览器/服务端隔离线**、**三级信任区**与**可执行的架构测试矩阵**静态与运行期双重锁死。

---

## 一、六个正交的一等原语

整个产品不再按模块各自发明状态机、缓存、预检与权限判断，而是由六个彼此正交的原语组合推导出全部能力：

| # | 原语 | 数学定义 | 核心实现 |
| --- | --- | --- | --- |
| **1** | **来源（Source）** | HRIS 员工快照、PDF 简历与招聘批次地位完全平等，均是一份带强类型档案列与可见标签的 `profile_source`。`person` 退回纯身份锚点（`person_id` + 全公司口径 `is_employee`）；身份、教育、经历、雇佣与面试记录各自通过复合外键直属唯一一份来源，删除来源即级联清理其事实。 | [`schema.ts`](../src/platform/db/schema.ts)、[`profile.ts`](../src/capabilities/ingestion/profile.ts)、[`sync.ts`](../src/capabilities/corpus/sync.ts) |
| **2** | **可见标签（Visibility）** | 人员资料只有 `public` 与 `org(org_path)` 两种口径（HRIS 恒为 `org`，空路径仅对 `*` 范围可见），寻访清单只有 `private` 与 `org(org_path)` 两种口径；两者共用唯一组织判定谓词 `orgContains` / `orgVisibleToViewer`。全库唯一视图 `visible_source` 派生全部事实表的行级安全策略。 | [`access.ts`](../src/platform/db/access.ts)、[`schema.ts`](../src/platform/db/schema.ts) |
| **3** | **结论（Conclusion）** | 凡生成式模型对内容的纯函数输出——经历核验（`assess`）、能力抽取（`extract`）、序列对齐（`align`）、词表归类（`review`）、PDF 视觉解析（`resume_parse`）——统一按 `(kind, fn_version, input_key) → output` 存入 `conclusion` 表（`assess` 采用可前缀扫描的 `criterionKey:segmentContent` 键配专用部分索引）。废除旧全局写者锁，改由严格四级全局锁序保证无环并发；核验代数将「已知最佳结论（`status`）」与「是否读全（`complete`）」拆为正交双分量。 | [`conclusion.ts`](../src/platform/db/conclusion.ts)、[`verdict.ts`](../src/capabilities/search/verdict.ts)、[`verification.ts`](../src/kernel/search/verification.ts)、[`locks.ts`](../src/platform/db/locks.ts) |
| **4** | **运行（Run）** | 一行带租约（`lease_until`）与取消位（`cancel_requested_at`）的 `run` 状态，配一张只追加单调序号 `run_event` 事件表。统一承载站内助手、搜索编译、后台语料任务与简历导入；`copilot_message` 只存定稿，进行中的回复只在运行事件里，由单一纯函数 `foldCopilotEvents` 折叠渲染与崩溃恢复；`run.signal` 全链路贯通并接入优雅停机，读取永不改库。 | [`run.ts`](../src/platform/db/run.ts)、[`event-stream.ts`](../src/surfaces/http/event-stream.ts)、[`run-stream.ts`](../src/routes/-lib/run-stream.ts) |
| **5** | **操作（Operation）** | 每项业务写操作全仓只有**一个事务内函数 `execute(tx, actor, op)`**，不知预检与提交之分。预检与提交均为**单趟执行**：预检在事务内真做一遍算对照与摘要后 `ROLLBACK`；提交在同一事务内先按主体编号有序加锁，只真做一遍、持锁用本次真实结果校验摘要——漂移或缺确认则整批回滚并交回最新预检，通过则同事务落全渠道审计与带 `ops_hash` 的幂等回执 `operation_commit` 后原子 `COMMIT`。 | [`executor.ts`](../src/capabilities/executor.ts)、[`registry.ts`](../src/capabilities/registry.ts)、[`commit.ts`](../src/capabilities/workspace/commit.ts) |
| **6** | **条件树（ConditionTree）** | 模型仍写最熟悉的 SQL，提交时经 `libpg-query` 解析下沉为封闭强类型 `Predicate` 谓词树（畸形条件严格拒绝、绝不静默丢弃；全部否定谓词统一以 `includeNull` 表达空值语义）。执行用参数化 SQL 与面向 HR 的中文说明均为这棵树的两个全函数无损投影；关键词与 AI 自然语言共享同一条不可变 `search_turn` 链。 | [`predicate.ts`](../src/kernel/search/predicate.ts)、[`predicate-sql.ts`](../src/platform/db/predicate-sql.ts)、[`predicate-explain.ts`](../src/kernel/search/predicate-explain.ts) |

---

## 二、架构全景

```mermaid
flowchart TB
    subgraph Shell["界面壳与外部调用方"]
        Web["TanStack Start 应用<br/>routes / components（单一 WorkspaceSplit · 单一 Run 订阅）"]
        ExtMcp["个人 AI 助手<br/>/api/mcp/workspace"]
        ExtWorker["外部解析 / 整理服务<br/>/api/mcp/{derive,review} · /api/{derive,review}"]
    end

    subgraph L5["5 · surfaces（薄入口层：鉴权、净化错误与协议投射）"]
        Rpc["RPC · rpc/*-functions.ts"]
        Http["HTTP / SSE · copilot · compile · verify · resumes · derive · review"]
        Mcp["MCP · workspace-mcp · corpus-mcp"]
        Jobs["后台排班 · jobs.ts"]
    end

    subgraph L4["4 · agents（生成式模型唯一调用层）"]
        SearchAgent["搜索编译器 & 经历核验（blind）"]
        CopilotAgent["站内 AI 助手 & 联系草稿（workspace）"]
        ResumeAgent["确定性逐页 PDF 视觉解析（offline-pii）"]
        CorpusAgent["内置单条并发语料求解器（blind）"]
    end

    subgraph L3["3 · capabilities（确定性领域能力与能力内核）"]
        KernelCap["Capability Kernel · catalog · executor（ROLLBACK 预检 / 原子 COMMIT）"]
        Domains["领域服务：search · corpus · ingestion · people · sourcing · pool · workspace · admin"]
    end

    subgraph L2["2 · platform（基础设施、迁移与安全原语）"]
        AiRt["AI 运行时 · 信任区路由 · Telemetry 计量"]
        PgPrim["版本化 SQL 迁移 · 只读启动校验 · RLS · Predicate SQL 投影 · Conclusion · Run"]
        Infra["Better Auth · 个人令牌 · 全渠道/幂等审计 · pg-boss · 原件存储 · 优雅停机"]
    end

    subgraph L1["1 · kernel（前后端共用纯契约与纯代数）"]
        Pure["Predicate 条件树与说明投影 · 核验代数 · 能力格 · 信任区 · 脱敏与联系清洗 · DomainError"]
    end

    Web --> Rpc
    Web --> Http
    ExtMcp --> Mcp
    ExtWorker --> Mcp
    ExtWorker --> Http

    Rpc --> KernelCap
    Rpc --> Domains
    Http --> CopilotAgent
    Http --> SearchAgent
    Http --> Domains
    Mcp --> KernelCap
    Mcp --> Domains
    Jobs --> CorpusAgent
    Jobs --> ResumeAgent

    CopilotAgent --> KernelCap
    CopilotAgent -. "跨区调用 ask_search" .-> SearchAgent
    L4 --> AiRt
    L3 --> PgPrim
    L3 --> Infra
    L2 --> L1
```

---

## 三、五层零例外 DAG 与浏览器/服务端生死线

`src/` 严格按自下而上的五层组织，依赖**零例外单向向下（含 `import type`）**；在此之上，静态守卫额外锁死**浏览器打包边界**，从根源杜绝数据库 Schema、RLS SQL 或服务端模块泄漏进前端产物。全部边界由 [`tests/architecture.test.ts`](../tests/architecture.test.ts) 以 TypeScript AST 静态守卫。

| 层 | 位置 | 职责 | 硬禁令 |
| --- | --- | --- | --- |
| **1. 核心层** | `src/kernel/` | 前后端共用的纯类型、纯校验与纯代数：模块清单、三层能力格、信任区、`Predicate` 条件树与中文说明投影、核验代数、脱敏与联系清洗、工作台操作与 `Run` 契约、`DomainError` | 禁止引入 `server-only`、数据库驱动、Node 内置模块、AI SDK，也不允许引用 `src/kernel/` 以外的任何内部模块 |
| **2. 平台层** | `src/platform/` | `db/`（版本化迁移引擎 `migrations.ts`、只读启动核验 `ready.ts`、Schema、RLS 快照、`Predicate → SQL` 投影与 `libpg-query` 沙箱、`Conclusion`、`Run`、`withTransaction`/`withDryRun`）、`ai/`（信任区路由、统一运行时与 Telemetry）、`auth/`、`audit/`、`jobs/`、`storage/`、`http/`、`runtime/`（部署装配与优雅停机） | 禁止反向引用能力层（含类型）；`schema.ts` 不含 `server-only`（供 `db:studio` 加载） |
| **3. 能力层** | `src/capabilities/` | 确定性领域读写服务与 Capability Kernel（`registry`、`catalog`、`executor`） | 禁止发起生成式模型调用；`corpus/` 与 `search/` 互不引用；`corpus/` 禁止引用 `ingestion/` |
| **4. 智能体层** | `src/agents/` | 全系统唯一允许调用 [`platform/ai/runtime.ts`](../src/platform/ai/runtime.ts) 的层 | 禁止被下层反向引用 |
| **5. 入口层** | `src/surfaces/` | 薄协议壳：`rpc/*-functions.ts`、`http/*.ts`、`mcp/*.ts`、`jobs.ts` | 禁止引用 `platform/db/`；`rpc/` 仅允许引用 `capabilities/`、`agents/`、`kernel/` 与 `platform/auth/access.ts`；`routes/api/` 只转发到 `surfaces/`（认证路由转发至 `platform/auth/auth.ts`） |
| **6. 界面壳** | `src/routes/`（非 `api/`）、`src/components/` | TanStack Start 页面与跨页组件 | **只允许引用 `src/kernel/` 与 `src/surfaces/rpc/`**（连 `import type` 都不允许碰 `platform/`、`capabilities/`、`agents/` 或非 RPC `surfaces/`） |

---

## 四、核心引擎深度说明

### 1. 版本化 SQL 迁移与零 DDL 运行时

数据库结构演进完全由 [`migrations/`](../migrations/) 下按序号排列、带 SHA-256 校验和的 SQL 迁移文件驱动，由 [`src/platform/db/migrations.ts`](../src/platform/db/migrations.ts) 执行并登记到 `schema_migrations`：

- **三处同源与启动目录无关**：生产部署（`bun run db:migrate`）、演示环境（`bun run demo`）与所有隔离集成测试（[`scripts/evaluation/database.ts`](../scripts/evaluation/database.ts) 的临时 schema）运行同一份迁移引擎与同一批 SQL 文件，已执行的迁移禁止篡改。`resolveMigrationsDir` 从模块路径向上定位 `migrations/`（再回退 `process.cwd()`），不依赖服务启动目录。
- **零 DDL Web 运行时**：[`src/platform/db/ready.ts`](../src/platform/db/ready.ts) 在进程首次读取前执行纯只读核验（检查迁移版本、校验和、门控视图、RLS 开关与策略完整性，以及 `session_user` 对 `talent_reader`/`talent_query` 的 `SET` 权限）。线上 Web 进程不再执行 `CREATE ROLE`、`GRANT` 或 `ALTER POLICY`，数据库账号无需 `CREATEROLE` 或 DDL 权限。
- **结构漂移守卫**：[`tests/migrations.test.ts`](../tests/migrations.test.ts) 逐项比对 `schema.ts` 与迁移后数据库的表、列、约束、索引、视图定义与 RLS 策略条件，并对每次跨版本升级（`0001 → 0010`）做真实数据保真验证。

### 2. AI 编译器运行时与计量

统一运行时 [`src/platform/ai/runtime.ts`](../src/platform/ai/runtime.ts) 按任务本质提供两种原语，并统一注入全抖动指数退避、末尾多余括号修复（`trailingBrackets`）、网关 `stream_options` 兼容降级、可配采样温度与结构化 Telemetry 计量（`profile`、`zone`、`model`、`steps`、`inputTokens`、`outputTokens`、`cachedTokens`、`reasoningTokens`、`reasoned`、`latencyMs`、`retries`、`repaired`、`fault`，不记录业务明文；[`src/server.ts`](../src/server.ts) 启动时登记，每次调用输出一行 `model_call` JSON）：

| 原语 | 适用场景 | 调用方 |
| --- | --- | --- |
| **`runStructured`** | 单步结构化编译（强制工具提交 + Zod 与 `accept()` 校验 + 定向自我修正，含 0/多工具调用纠偏） | 经历核验（`assess`）、内置语料单条并发抽取/对齐/词表整理（`corpus/solver`）、确定性逐页 PDF 视觉解析（`resume-parser`）、联系纪要草稿（`touch-draft`） |
| **`runAgent`** | 依赖中间观测的多步探索 | 查询编译（`understand`，只读工具并行、`submit` 串行、总预算上限；经历或人太多、列不出名单时说清宽在哪里，模型自己写宽了就改，HR 的原话就这么宽则原样重交可通过，模型不替 HR 加限定，由名单页请 HR 收窄）、站内 AI 助手（`copilot`，动态上下文随最新用户消息发送以保护系统提示词前缀缓存）。工具抛出未处理的异常时停掉整次对话并把原始异常抛给调用方，不再请求模型；写错的条件、超时这类模型改一改就能好的失败由工具写进返回值 |

- **时限只防卡死，不催进度**：`endpointPolicy` 管每次 HTTP 请求的超时与重发；多步对话（查询编译、站内助手）另有一个宽松的总时限，只兜住一直绕不出来的对话，默认总能容下一次超时、等满退避再重发，助手的总时限还包得住它等的那次完整编译。界面有实时进度与「停止」，要不要继续等由用户决定。
- **故障如实分类**：`unreachable`（没连上，含 DNS 与 TLS）、`timeout`（等不到回应）、`rejected`（端点拒绝）各有说法。调用方把自己的时限并进 `signal` 时，先认超时，剩下的中止才算有人叫停；流式回答中途被掐断同样报出，不把半截话当成答完。
- **思考开关每档只发一种写法**：`*_THINKING_PARAM` 选定网关认的字段，运行时不协商、不叠加；写错的值在启动与体检时直接报错。`bun run doctor --probe-ai` 走同一条调用路径发一次合成请求，关了思考却仍有思考用量即判错误。核验结论的版本含思考开关，开与关得出的结论互不混用。

### 3. 搜索全链路：条件树编译 → 确定性圈出候选人 → 按固定先后核验 → 名单只列确认的人

1. **单一条件树与单链搜索**：
   - AI 搜索由 `understand` 作为 `search_compile` 运行推进（`GET /api/search/compile` SSE 流式推送轨迹、`DELETE /api/search/compile` 随时中止），提交时 `sandbox.ts` 一次性解析 SQL 为封闭 `Predicate` 树；无法无损翻译为中文说明的写法当场拒绝重写，畸形条件严格拒收（绝不静默丢弃）。所有否定类列谓词统一用 `includeNull` 表达空值语义，在 SQL 三值逻辑与中文说明间逐项对齐。
   - 关键词搜索在前端/核心层直接构造 `Predicate` 条件树，写入同一条 `search_turn` 链，下一轮可直接用自然语言追问或由 AI 助手接手微调；几个词用顿号、逗号或换行隔开可一次写下，有一个不合规或放不下就整批不收并说清原因。写着没收进条件的字，回车、点浮层外面与提交搜索守同一套规矩（[`keywords.ts`](../src/kernel/search/keywords.ts) 的 `addDraft` / `applyDrafts`）：收不下就留在框里说明原因；只有行业那一框的字是在筛建议，和建议同名就收，对不上就随浮层一起清掉，不拦人。经历词每词一条、都要满足；公司、行业、部门、学校各合成一条，同类满足任一即可。「行业」只落成 `main_industries` 的结构化判断，按整个名字找，行业名从不写进可检索的文字，所以输入框里只收建议给出的正式行业名，手写的一律不收；写经历词时的联想同时给出同名的行业、部门（含上级部门）与公司，由用户选定加到哪一类，只有按整名找的行业写人数，按包含找的公司、部门与学校只按人数排先后；历史升级无法无损转换的旧条件保留原名称并标记 `off: "legacy"`，不悄悄放宽名单。
2. **确定性执行、前缀索引核验读取与统一排序代数**：
   - **一条条件说什么，和怎么用它分开**：找谁、怎么认是内容（[`query.ts`](../src/kernel/search/query.ts) 的 `whatKey`），必须、加分或排除，停没停用，叫什么名字是用法。`identityKey` 只认编号加内容，所以 HR 在页面上切换与 AI 改 `mode` 得到同一条条件，原来没写判据的不用补写；用法变了仍算一次改动，照样列进历史。哪几档用法可选只由 `allowedModes` 决定，菜单、按栏位拼条件与收条件时的校验都用它。
   - **一列的取值能不能逐个列出来，只在目录里声明**（[`catalog.ts`](../src/kernel/search/catalog.ts) 的 `ValuePolicy`）：封闭枚举直接列；有序档位连同档高列与所属的 `scale` 流写在同一列上，登记过的档才列；来源自由填写的守 `BLIND_MIN_PEOPLE`；没声明的不能列。
   - **一段经历有哪些文字，全系统只有一份说法**：[`registeredTexts`](../src/kernel/experience.ts) 定义登记的文字，[`route-texts.ts`](../src/capabilities/corpus/route-texts.ts) 据此展开，核验读的段落文字取自同一处：核验读得到的字都搜得到，反过来也一样。登记的文字在同步与入库时当场可搜，模型解析只往上叠加技能；没解析、解析失败与没抽出技能，都不会少一个字。部门只有 `departmentText` 一种写法：登记的部门名不在路径上时接在末段，检索、核验与依据展示都用它。
   - **怎么说是一份，存在哪分两处**：条件里能写的来源始终是六路（`ROUTES`）。其中五路（`DICTIONARY_ROUTES`：`role` 任职记录、`title` 岗位、`skill` 技能、`department` 任职部门、`company` 公司）是短文字，去重后写进说法词典 `phrase`，由 `experience_phrase` 连到经历；第六路 `description` 简历原文几乎人人不同，去重没有意义，也不该放进没有行级安全的 `phrase`，只留在 `experience.description`，检索时就地匹配，看不看得见由行级安全决定。`department`、`company` 不进词表、技能分面与 `term_in_use`。
   - **召回只走一条路**（[`phrases.ts`](../src/capabilities/search/phrases.ts) 的 `hitsOf`）：每条条件一次查询，词典五路的正则命中与词表同义词，并上在 `experience.description` 里就地匹配到的原文，命中的编号不在应用与数据库之间来回传；再按 `Predicate`（含 `h.route`、`h.engagement`）逐处判断，每段留最强的一处作依据。没有按命中数切换的旁路，也没有段数阈值；一个人命不命中只看他自己写了什么，与谁在看、库里还有多少人无关。单独看一个人时只匹配他自己的说法与原文。试写法、目录里查名字、关键词联想与召回由 `catalog.experience` 这一个关系决定哪些段算数：待业不算，几份资料写了同一段时只算看得到的最早一份，哪里都不另写去重规则。这个视图不带简历原文，匹配原文时读的是同样受行级安全约束的 `experience` 行，再只留视图认下的编号。一致只在同一次快照之内：先试写法再正式检索是两次快照，中间有同步或换了账号，人数可以不同。正则写错或超时一律报错，不当成没有命中。
   - **0 只属于「查到了」**：`SearchOutcome` 分两支，`Listing` 列出了名单，人数、分面与名单都是查出来的，0 就是一个也没有；`unlisted` 是经历或人太多、列不出，类型上就没有 `total` 与名单，只带原因。试跑（`probe`）、试写法（`findPhrases`）、`get_search_turn` 与命令行同一口径：没查成只给原因，不填 0；目录取值（`valuesOf`）另报 `suppressed`，即各只有一个人、没有列出的种数，与「没有取值」分开说。列不出时名单页给 HR 两条路：「只看写在岗位、任职与技能上的」给太宽的条件补上 `h.route in ('role','title','skill')`，或去掉那一项；收窄由 HR 点，系统与模型都不代劳。
   - **先定人再取经历**：有必须项且不止一条主张时，先定下必须项全都碰得上的人，再取他们的经历，一个宽词不会撑爆整次搜索。
   - **按词排除默认只认任职记录、岗位与技能**：不带 `criterion` 的按词排除命中即生效，又没有自己限定 `h.route` 时，由 [`query.ts`](../src/kernel/search/query.ts) 的 `effectivePredicate` 在读取时补上 `h.route in ('role','title','skill')`；原文、部门与公司名里带到一句不会把人排除。条件里只存说过的要求，这条默认限制不落库；执行（`readyIn`）与条件详情（`explainCondition`）取同一份结果，说的就是实际执行的。需要读经历的排除不加这条限制。
   - `execute.ts` 在同一授权快照内由 `predicate-sql.ts` 生成参数化 SQL（匹配经历以数组参数传入，无需每请求建临时表 `hit`），在 `talent_query` 角色下执行；`catalog.experience` 自动对跨来源同 `content_key` 经历去重，并在不读公司列时保持规划器连接消除。
   - 核验结论以纯文本 `IMMUTABLE` 指纹构造拼接键 `criterionKey:segmentContent`（`assess-v6`），无字面 `patterns` 的纯判据搜索使用防泄漏范围比较（`~>=~` / `~<~`）直击 `conclusion_assess_prefix` 部分索引，避免在 RLS 下全表哈希扫描 `experience`。
   - **段内容指纹按入料算，不是送审文字的哈希**（[`verdict.ts`](../src/capabilities/search/verdict.ts) 的 `SEGMENT_CONTENT`）：登记字段、原文与起止日期，加上抽取版本与推断序列，任何一样变了旧结论就不再套用。它宁可多判：只改了日期、职级或推断序列，送审的字没变也会重读一遍。它认不出的是代码怎么拼、怎么遮这些字：改了 `segmentText`、`registeredTexts` 或脱敏规则，已有结论照旧沿用，要作废就手工升 `assess-v6` 的版本号。
   - **只有两类底层事实**：当前授权快照里的人员与经历 `E`，以及按内容寻址、可以只有一部分的结论 `V`（`(判据, 段内容) → 结论`）。其余全部现算，不另存、不另立规则：
     - `E → 候选人与核验先后`（[`rank.ts`](../src/capabilities/search/rank.ts) 的 `queueOrder`），完全不看结论，因此刷新、重试与多人同看都落在同一批人上；
     - `E + V + 筛选 → 每个人的去留、分数、结论档、依据与还要不要读`，由 [`execute.ts`](../src/capabilities/search/execute.ts) 的 `evaluate()` 一次算出，再由 `present()` 取成一页名单、不符的人与分面。详情页单独取一个人（`personMatch`）、清单匹配（`matchPerson`）、助手与个人 MCP 的 `readSearchTurn`、核验要读谁（`verificationInputs`）都从同一次计算里取；
     - 核验只往 `V` 里补缺的结论，读到哪一步算确认、哪一步可以停，用的是同一组函数（`claimsVerified` / `standingOf`）。[`search-determinism`](../tests/search-determinism.test.ts) 打乱完成先后、改变批大小、中途停下再接着读，验证 `E` 与 `V` 相同时以上各处结果逐字相同。
   - **一条条件的结论**（[`verification.ts`](../src/kernel/search/verification.ts)）由累计时长门槛 `M`（`minMonths`，不设时有一段就算）决定。把段按分数从高到低累计时长，刚好攒够 `M` 的那一段的分数就是 `S_M`，它也是界面摘录与理由所指的那一段。没读的段按 0 分估得下限 `L`，按 100 分估得上限 `H`：`H = 0` 时剩下的怎么判都不够，当即不成立、不再读其余段；`L > 0` 时按 `L` 给出结论；其余为待定。全部命中段都有结论，或 `H = 0`，才算成定局（`complete`）。必须项与加分项同一算法；排除项不看时长，有一段 `fit` 就算踩中。召回仍按命中段的原始时长，不受结论影响。
   - **一个人的去留**：约束性判据（带 `criterion` 的 `must` / `exclude`）全部成定局且没有不成立的是**名单**；任一约束已确定不成立的是**不符**，不等其余条件；其余是**未读**。没有约束性判据时名单就是全部候选人，带判据的加分项照常自动核验、只影响先后，判不符也不减分。
   - `total`、分面与分页只对名单计算；`excluded`、`unread`（去留未定）、`remaining`（还有经历可读，含只差加分项的人）、`frontier` 与 `frontierUnread` 另行报数，不符的人经 `view: "excluded"` 走同一条分页路径。界面不在客户端再过滤，加载的 50 行就是 50 个已确认的人。
   - 收窄筛选会同时去掉一部分经历：候选人只减不增，但没读完的那段被筛掉后，剩下的经历可能已全部读过，名单因此可能多出人。分面按同一套去留规则在「再选上这个取值」的名单里数，这样的人所在的取值不会消失，也不会显示 0。人数与有哪些取值可选是两回事：能多选的维，名单上的人算数的经历里有的取值都列出来，单选它留不下任何人时人数写 0（20 个月大厂加 20 个月外企、要求累计 36 个月，两样一起选才有人）；只能单选的维不列选了也没人的取值。手填的取值（如经历时长至少 9 个月）不在预设档位里，照样按当前名单数人。
   - 有两套先后，各管一件事。**先看谁**（`queueOrder`）：有经历可读 → 同段覆盖（`sameSegment`，一段经历里最多同时命中几条必须项）→ 命中档位（`hitClass`，岗位、任职或主导的技能 > 做过 > 只提到，或只写在原文、部门、公司名里；多条必须项看最弱的一条）→ 时长、近因、强度与加分项 → 编号，全程不看核验结论。**名单先后**：匹配分（没有分数的在后）→ 结论档 → 去掉不符段后的同段覆盖 → 去掉不符段后的命中档位 → 去掉不符段后的时长近因强度 → 编号。时长只在同一档里比，岗位上写着的一年稳排在只在原文里提过的十年前面，被判不符的段也不再抬高同分者的先后。匹配分 `personScore` 有必须项或排除项要读经历时取必须项里最低的一条，都没有时取加分项里最高的一条，与行尾、浮层里的分数是同一次计算；排除项拿不准不改写匹配分，同分时没有疑点的排在前面，另挂「排除项待确认」。
3. **按先后合批、只补缺的核验**：
   - 核验不登记运行：`POST /api/search/verify` 是有意保留的例外，用不留状态的 SSE 流，不进 `run` / `run_event`。进度本来就由 `conclusion` 逐批记着，断开后重新请求就从剩下的接着读；而没有人在看名单时必须立刻停止调用模型，不能像后台任务那样继续跑完。
   - 每次请求按 `queueOrder` 现算该读谁。同一条先后上有三种走法：`frontier` 读最前 `VERIFY_FRONTIER = 150` 人里没读完的；`more` 从上次看到的位置往后再挑 150 个没读完的，读不成的人不会挡住后面的，后面没有了再回头补前面的；`retry` 只重读点名的那几个位置（至多 150 个）里没读完的，绝不多看别人。另有 `people` 读指定的人。首个进度事件带上 `window { queueHash, cursor, picked }`：`picked` 是这次挑中的位置，不含中间跳过的人；`cursor` 是下次接着看的起点。`queueHash` 是候选人先后的指纹，对不上时 `retry` 什么也不读、`more` 从头开始，由页面按新名单重来。页面把位置按 `(轮次, 筛选)` 存在本标签页里，没读成的每一批单独记、不合并，「重试未完成」一次重试一批、没成就换下一批；刷新后它与「接着看」仍各自可用。
   - 每条带判据条件同时产出 `status`（已知最佳结论：`fit`/`borderline`/`pending`/`unfit`/`absent`）与 `complete`；`complete` 为假的约束不能算确认，已有 `borderline` 缓存也要把其余段读完。
   - [`verifyPlan`](../src/agents/search/verify.ts) 不分组等人：同时在读的批数有上限，空出一个就从最靠前、还没读完的人该读的那条条件开始，把同一条件下眼下能读的段凑满一批，读完一批立即落盘。约束性条件按待读段数从少到多逐条读，已判不符的人不再读其余条件，留下的人再读加分项。
   - [`assessorOf`](../src/agents/search/assess.ts) 按材料决定合批（`batchesOf` 是唯一的切批规则）：没有简历原文的段跨人合批（每次至多 12 段、12 KiB），带 `简历原文` 的段一次只读一个人（至多 6 段、12 KiB）。单段超过 12 KiB 时独占一次请求，保留全文。每段文本过本人的脱敏器；凡是会被别人看到的文字——整批共用的判据、跨人合批的段、模型写回的理由、退回重答时交还的原回答——都再过一遍这次计划里**全部人员**的脱敏器，不论谁在哪条条件上已有结论，在切批之前就定好，拆开重问也不会带出不在这一批里的人。条件的显示名不进提示词。相同版本、判据与内容的段在进程内由 `singleflight` 合并：接上别人在途的与自己新发的分开等、分开落盘，别人那次卡住不拖累自己的；接来的理由要用自己这次的脱敏器再验一遍，写着自己这边的人就不收，单独另问。理由里的系统用语只有经历或判据单独说到时才放行，「大模型训练」不放过「模型判定」。
   - 只有模型答了却不合格（`Unanswered`）的跨人批次才逐段各问一次；超时、限流与服务端错误只保留运行时自带的一次重发，不拆批加压；密钥不对或没有权限时，在让出并发名额之前就中止整次核验，在途的断开，逐段重问与重新核验排着队的都不再发，余下的人算没读成。
   - 分数按结论分段：`fit` 75–100、`borderline` 1–74，越界退回重答，通过后归到最近的 5 分档；`unfit` 不带分数与摘录。每个结论都必须有一句不为空的业务理由。
   - `POST /api/search/verify` 经共用 [`event-stream.ts`](../src/surfaces/http/event-stream.ts)（含 15s keepalive）推送 `progress`（计数，按队列核验时首个另带 `window`）与 `done`；请求体按 `mode` 严格校验，多出不认识的字段一律 400；人员与结论一律由页面重新读取名单得到，不另设一份流内状态。端点未配置返回 503，条件不成立返回 422。断开即停，已落盘的结论照样有效。
   - `mode: "people"` + `force: true` 重读指定人员：不接别人在途的结论；请求一到、取数之前就给点名的每个人占好位置，同一个人在本进程内按到达先后一次一次读，先点的再慢也不会反过来盖住后点的；同一判据下的同一段内容只问一次，去留按哪份结论算，写下的就是哪份；读完或已确定不符才一次覆盖 `conclusion`，中途失败时旧结论原样保留。模型调用始终在数据库事务之外；单次超时在 `assessGate` 放行后计时，一次核验最多用三倍的时间，容得下一次超时、一次重发和一次纠正重答。

### 4. 离线语料、确定性简历解析与可证明无环锁序

- **废除全局语料写者锁，确立四级全局锁序（[`locks.ts`](../src/platform/db/locks.ts)）**：全库不再有阻塞一切写入的单一会话锁，跨表写事务统一使用带 `current_schema()` 的 64 位事务级建议锁，按严格偏序获取：**① `syncLock` → ② `identityLock` → ③ `termLock` → ④ `phraseSharedLock` / `phraseExclusiveLock` → 业务行**。
  - 所有写入经历与说法的业务事务只持共享锁 `phraseSharedLock`；孤立说法回收 `pruneOrphanPhrases` 抽离为独立短 GC 事务（仅持 `phraseExclusiveLock` 且不等任何业务行锁），从结构上消灭 AB-BA 死锁。
  - HRIS 同步在事务外完成数据提取与构建，写事务内按 `syncLock → identityLock` 排队并仅定向清理本次失去人事资料的孤儿 `person`，绝不误删并发发布的外部资料。
  - `conclusion` 的函数版本按场景显式分层：在线强一致场景（`assess`、`resume_parse`）将模型名编入 `fn_version`；离线大语料场景（`extract`、`align`、`review`）按语义版本与提示词/目录指纹失效、模型名记于元数据列 `model`。
- **确定性简历流水线**：[`resume-parser.ts`](../src/agents/ingestion/resume-parser.ts) 确定性读取 PDF 全部页文字（≤6 页全页配图，>6 页对低字数扫描页配图并按每批 ≤6 图分段合并），透传 `run.signal`，以强类型 `resumeSchema` 发起 `runStructured`，结果按 PDF SHA-256 缓存在 `conclusion`（文件经 10 分钟宽限期回收时同步清理）。
- **轻量词表归一化**：全面退役独立的 `EMBED_*` 向量服务，词表近邻直接由字符二元组重叠与经历共现统计在毫秒内完成，审查判定以有预算的小批并发写入 `conclusion`。
- **统一有效联系日**：`person_touch` 落盘同日历时区的 `recorded_day`，全系统有效联系日统一为 `coalesce(touched_at, recorded_day)`，使名片最近联系日、`catalog.touch`、搜索筛选「从未联系」与按登记日封顶的保护期四处口径完全一致。

### 5. Capability Kernel、纯粹运行总线与单一前端壳

- **Capability Kernel（`catalog.ts` + `executor.ts`）**：
  - 全部查询与命令按 `(部署模块, 账号能力, 通道, 信任区)` 动态裁剪 Schema 与权限（非 UI 通道的 `zone` 参数由 TypeScript 编译期强制必填）；删除与管理类命令类型级锁死 `["ui"]`。
  - 写命令收敛为**单趟执行 + 唯一 `digest` 确认机制**：删除一切双轨确认字段与双套参数 Schema；提交前按主体编号有序加锁（`lockSubjects`），整批只真实执行一遍并持锁验指纹——漂移或缺确认即回滚并返回最新预检与 `digest`（彻底消灭两遍执行间的锁释放时间窗）；页面单按钮提交（`submitCommand`）、AI 助手提议卡片（整批重检 + 必带 `digest`）与 MCP `commit_operations`（带 `digest` 与可选 `idempotencyKey`）共用同一条执行通道，重放时按 `current_schema()` 锁键并校验 `ops_hash`。
- **纯粹运行总线与前端收敛**：
  1. **消息只存定稿**：`copilot_message` 仅允许 `done` / `stopped` / `failed` 终态，进行中的回复只存在于 `run` + `run_event`，由 [`foldCopilotEvents`](../src/kernel/workspace-ops.ts) 统一负责前端流式渲染、服务端定稿落盘与崩溃后只读/补记恢复；后台任务与简历解析全链路尊重 `run.signal`，优雅停机时 [`shutdown.ts`](../src/platform/runtime/shutdown.ts) 主动中止本进程活跃运行。
  2. **路由加载与精准刷新**：`__root__.tsx` 客户端缓存 `currentUser()` 与 `deployment`，消除导航与切人瀑布；服务端 [`history.ts`](../src/capabilities/workspace/history.ts) 统一分页合并对话与独立搜索历史；写操作后通过 [`refresh.ts`](../src/routes/-lib/refresh.ts) 精准刷新受影响列表与同屏详情。
  3. **单一运行订阅与单一空间分栏**：[`run-stream.ts`](../src/routes/-lib/run-stream.ts) 统一订阅编译与助手 SSE（带 `afterSeq` 续传与 15s 心跳），助手会话严格归属当前标签页；[`app-layout.tsx`](../src/components/ui/app-layout.tsx) 以 880px 单一断点与容器查询（`@md:`/`@lg:`）统一全站主从分栏与聚焦详情，恢复 `/s/$turnId/p/$personId` SSR。

---

## 五、四维纵深安全与审计模型

1. **三级模型信任区（[`trust-zones.ts`](../src/kernel/trust-zones.ts)、[`router.ts`](../src/platform/ai/router.ts)）**：
   - `blind`（`understanding` / `assess` / `extract` / `align` / `review`）：按文字是谁写的定界，绝不跨区借用端点。

     | 文字的作者 | 怎么进 `blind` |
     | --- | --- |
     | 系统：说明、封闭枚举、档位表、行业与名企知识字典 | 直接进 |
     | 模型或判定方：上一轮条件的判据、判定方起的上位词（`term.coined`）、从遮过的原文里抽出的技能 | 直接进 |
     | 查看者：他说的话、他主动选入检索条件的词（包括从联想里点选的） | 按他的原话对待，直接进；联想本身只给有权限的 HR 看，不设人数门槛 |
     | 库里的某个人：经历原文、岗位名、部门名、来源自由填写的取值 | 只过一道闸，见下 |

     带着人的整段文字经查看者无关的唯一脱敏源 [`blindRedactors`](../src/platform/db/blind-redactors.ts) + [`blindRedactor`](../src/kernel/redaction.ts) 逐人遮蔽（聚合该人全库所有来源的姓名、工号、编号与联系方式，并做 NFKC 全角兜底），不受当前查看者 RLS 裁剪，免得漏遮或污染共享缓存。聚合出来的列表对不上某一个人、没法逐人遮：至少 `BLIND_MIN_PEOPLE = 2` 位不同的人写过才列出来（试写法的 `top`、查名字与自由填写列的 `values`、送去整理的岗位名），只有一个人写过的只计入人数。这个门槛在取数的那份快照上判定一次：领走的词表题照常判完，不在发送、重试或交卷时再核对人数；不够人数的旧题由下一次领题与整理移出队列。
   - `workspace`（`copilot`，含联系纪要整理；不再设独立 `TOUCH_*`）：可发送当前账号可见的姓名、清单与联系纪要；本地可回退 `LLM_*`，生产须指独立合规端点；非 UI 通道（`copilot` / `mcp`）取/执行只读能力在类型上强制必传 `zone`。
   - `offline-pii`（`resume`）：含完整 PII 的 PDF 文字与 PNG 仅发往 `RESUME_*` 离线端点，绝不回退；入库前经 [`contact.ts`](../src/kernel/contact.ts) 精确剥离联系方式而不误伤日期与指标数字。
2. **纯净三层能力格（[`modules.ts`](../src/kernel/modules.ts)、[`auth.ts`](../src/kernel/auth.ts)）**：
   - `effectiveAbilities = deploymentAbilities(modules) ∩ accountAbilities(account) ∩ channelAbilities(auth)`，无任何外挂布尔补丁。
3. **PostgreSQL 行级隔离（RLS）与模块门控**：
   - 所有业务读取经 `withReadSnapshot` / `withCorpusSnapshot` 声明 `Scope` 与 `talent.modules` 并切至 `talent_reader`；所有来源事实表的 RLS 均从单一视图 `visible_source` 派生，寻访清单复用同一 `orgVisibleToViewer` 谓词；`search_turn`、`copilot_session`、`copilot_message`、`run`、`run_event`、`operation_commit`、`sourcing_list`、`person_touch`、`person_owner` 均启用 RLS（`copilot_session` 与 `operation_commit` 严格仅归属发起人，不开放 `*` 范围）。`withAuditSnapshot` 全库 AST 锁死仅 `snapshot.ts` 与 `audit.ts` 两处。
4. **单一审计出口、全渠道非空写审计与资源级幂等查看审计（[`audit.ts`](../src/platform/audit/audit.ts)）**：
   - 全仓仅 [`audit.ts`](../src/platform/audit/audit.ts) 允许写入 `audit_event`（AST 守卫锁死），只追加不修改；除外部解析服务 `derive-read` 外，所有审计均在类型与数据库约束层（`audit_event_actor_subject_v4`）强制记录非空 `channel`（`ui`/`copilot`/`mcp`/`system`）与 `token_id`。
   - **全部渠道的写操作**均与业务改动同事务提交审计；审计失败则业务回滚。
   - 单资源查看（人员详情、搜索里单独取一个人的依据、已发布 PDF、待审 PDF 原件与待审匹配候选人）按 `(user_id, action, resource_type, resource_id, access_day)` 幂等落盘：审计失败仍阻断返回，同日重复刷新或预取不再灌水；外部令牌批量返回非空名单前仍前置写访问审计。

---

## 六、单代码多形态部署装配

预置形态（`search` / `sourcing` / `workbench`）与配置见 [README.md](../README.md#部署形态)。

```mermaid
flowchart LR
    core["core · 搜索内核（必选）"]
    sourcing["sourcing · 寻访协作"]
    pool["pool · 外部人才库与跟进"]
    copilot["copilot · 站内 AI 助手"]
    mcp["mcp · 个人工作台 MCP"]

    core --> sourcing
    core --> pool
    core --> mcp
    sourcing -. "至少启用其一" .-> copilot
    pool -. "至少启用其一" .-> copilot
```

- 在职员工入职前的外部工作经历属于 `core`；`pool` 隔离非在职外部候选人来源、PDF 原件、联系流水、跟进人与历史面评。
- 全部形态共用同一套表结构与迁移文件，关闭模块后数据在库内保留但经 RLS 与能力格完全不可见；历史搜索链中引用停用模块的条件由 `predicate-sql.ts` 结构化识别为 `disabledConditions` 并支持一键移除重搜。

---

## 七、可执行架构守卫矩阵

全部架构不变量纳入 `bun run verify`，不靠人工约定维持：

| 守卫范围 | 验证入口 |
| --- | --- |
| 五层 0 例外向下依赖、浏览器/服务端边界、`corpus`↔`search` 与 `corpus`↛`ingestion` 绝缘、生成式调用仅限 `agents/`、`kernel/` 纯净、`surfaces/rpc/` 边界、`withAuditSnapshot` 仅两处、单一 `auditEvent` 写出口、单一 `execute` 命令契约、零 `facts.ts`/零 `canWrite` | [`tests/architecture.test.ts`](../tests/architecture.test.ts) |
| 版本化迁移引擎、模块相对路径定位、校验和防篡改、`schema.ts` 与迁移后库零漂移、`0001→0010` 跨版本数据保真升级、Web 零 DDL 运行时验证 | [`tests/migrations.test.ts`](../tests/migrations.test.ts) |
| `Predicate` 条件树规范化、否定空值三值等价性、严格拒收畸形条件与旧条件 `legacy` 停用保留、`assess` 前缀索引 `EXPLAIN` 验证、累计时长门槛的上下限、名单 / 不符 / 未读三分、核验先后与结论无关、同样的事实与结论在各处结果相同、合批脱敏与短路、断点重试与接着看、重新核验的先后、拒绝后立即停手、排序与分数同源 | [`predicate`](../tests/predicate.test.ts)、[`verdict-lookup`](../tests/verdict-lookup.test.ts)、[`verification`](../tests/verification.test.ts)、[`rank`](../tests/rank.test.ts)、[`execute`](../tests/execute.test.ts)、[`assess`](../tests/assess.test.ts)、[`search-verify`](../tests/search-verify.test.ts)、[`verify-recovery`](../tests/verify-recovery.test.ts)、[`search-determinism`](../tests/search-determinism.test.ts)、[`person-standing`](../tests/person-standing.test.ts)、[`verify-reach`](../tests/verify-reach.test.ts)、[`turn-verify`](../tests/turn-verify.test.tsx) |
| 统一内容寻址 `conclusion`、四级全局锁序与双连接并发无死锁/不误删外部资料、查看者无关全来源 `blindRedactors` 脱敏、确定性逐页 PDF 流水线 | [`lock-order`](../tests/lock-order.test.ts)、[`derivation-state`](../tests/derivation-state.test.ts)、[`contact`](../tests/contact.test.ts)、[`understand-privacy`](../tests/understand-privacy.test.ts)、[`external-derive`](../tests/external-derive.test.ts)、[`talent-import`](../tests/talent-import.test.ts) |
| 单趟 `Operation` 持锁验指纹防漂移、`ops_hash` 幂等回执、全渠道非空事务写审计与幂等资源查看审计、纯净三层能力格与 RLS 隔离 | [`workspace-ops`](../tests/workspace-ops.test.ts)、[`workspace-mcp`](../tests/workspace-mcp.test.ts)、[`audit`](../tests/audit.test.ts)、[`capabilities`](../tests/capabilities.test.ts)、[`search-snapshot`](../tests/search-snapshot.test.ts)、[`profile-visibility`](../tests/profile-visibility.test.ts)、[`modules-server`](../tests/modules-server.test.ts) |
| 纯粹 `run` 总线（消息只存定稿、`foldCopilotEvents`、`run.signal` 与停机中止）、AI Telemetry 与退避/预算、前端单一分栏与多形态 UI 收敛、`doctor` 体检与优雅停机 | [`run`](../tests/run.test.ts)、[`copilot-reply`](../tests/copilot-reply.test.ts)、[`ai-runtime`](../tests/ai-runtime.test.ts)、[`ai-router`](../tests/ai-router.test.ts)、[`endpoint`](../tests/endpoint.test.ts)、[`copilot-search`](../tests/copilot-search.test.ts)、[`modules-ui`](../tests/modules-ui.test.tsx)、[`doctor`](../tests/doctor.test.ts)、[`shutdown`](../tests/shutdown.test.ts)、[`disconnect`](../tests/disconnect.test.ts) |
