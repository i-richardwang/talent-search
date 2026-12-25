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

[模型运行时](../src/platform/ai/runtime.ts) 统一处理请求时限、退避重试和用量计量。`model_call` 只记录配置、耗时、用量与故障分类，不记录业务明文。

| 原语 | 适用场景 | 调用方 |
| --- | --- | --- |
| **`runStructuredStream`** | 同一请求按完整数组元素交付，核验流的结束原因与完整输出，传输中断时保留已交付项 | 经历核验（`assess`） |
| **`runStructured`** | 单步结构化编译（强制工具提交 + Zod 与 `accept()` 校验 + 定向自我修正，含 0/多工具调用纠偏） | 内置语料单条并发抽取/对齐/词表整理（`corpus/solver`）、确定性逐页 PDF 视觉解析（`resume-parser`）、联系纪要草稿（`touch-draft`） |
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
     - `E + V + 筛选 → 每个人的去留、分数、结论档、依据与还要不要读`，由 [`execute.ts`](../src/capabilities/search/execute.ts) 的 `evaluate()` 一次算出，再由 `present()` 取成一页名单与分面。详情页单独取一个人（`personMatch`）、清单匹配（`matchPerson`）、助手与个人 MCP 的 `readSearchTurn`、核验要读谁（`verificationInputs`）都从同一次计算里取；
     - 核验只向 `V` 补缺，不改判，读到哪一步算确认、哪一步可以停，用的是同一组函数（`claimsVerified` / `standingOf`）。[`search-determinism`](../tests/search-determinism.test.ts) 打乱完成先后、改变批大小、中途停下再接着读，验证 `E` 与 `V` 相同时以上各处结果逐字相同。
   - **一条条件的结论**（[`verification.ts`](../src/kernel/search/verification.ts)）由累计时长门槛 `M`（`minMonths`，不设时有一段就算）决定。把段按分数从高到低累计时长，刚好攒够 `M` 的那一段的分数就是 `S_M`，它也是界面摘录与理由所指的那一段。没读的段按 0 分估得下限 `L`，按 100 分估得上限 `H`：`H = 0` 时剩下的怎么判都不够，当即不成立、不再读其余段；`L > 0` 时按 `L` 给出结论；其余为待定。全部命中段都有结论，或 `H = 0`，才算成定局（`complete`）。必须项与加分项同一算法；排除项不看时长，有一段 `fit` 就算踩中。召回仍按命中段的原始时长，不受结论影响。
   - **一个人的去留**：约束性判据（带 `criterion` 的 `must` / `exclude`）全部成定局且没有不成立的是**名单**；任一约束已确定不成立的是**不符**，不等其余条件；其余是**未读**。没有约束性判据时名单就是全部候选人，带判据的加分项照常自动核验、只影响先后，判不符也不减分。
   - 名单、分页、分面与搜索详情都只交付入选者。`unread` 是去留未定的人数，`remaining` 还包含已入选但加分项未读完的人。只有 `total` 与 `unread` 均为零才能确认没有匹配人选。
   - 收窄筛选会同时去掉一部分经历：候选人只减不增，但没读完的那段被筛掉后，剩下的经历可能已全部读过，名单因此可能多出人。分面按同一套去留规则在「再选上这个取值」的名单里数，这样的人所在的取值不会消失，也不会显示 0。人数与有哪些取值可选是两回事：能多选的维，名单上的人算数的经历里有的取值都列出来，单选它留不下任何人时人数写 0（20 个月大厂加 20 个月外企、要求累计 36 个月，两样一起选才有人）；只能单选的维不列选了也没人的取值。手填的取值（如经历时长至少 9 个月）不在预设档位里，照样按当前名单数人。
   - 有两套先后，各管一件事。**先看谁**（`queueOrder`）：有经历可读 → 同段覆盖（`sameSegment`，一段经历里最多同时命中几条必须项）→ 命中档位（`hitClass`，岗位、任职或主导的技能 > 做过 > 只提到，或只写在原文、部门、公司名里；多条必须项看最弱的一条）→ 时长、近因、强度与加分项 → 编号，全程不看核验结论。**名单先后**：匹配分（没有分数的在后）→ 结论档 → 去掉不符段后的同段覆盖 → 去掉不符段后的命中档位 → 去掉不符段后的时长近因强度 → 编号。时长只在同一档里比，岗位上写着的一年稳排在只在原文里提过的十年前面，被判不符的段也不再抬高同分者的先后。匹配分 `personScore` 有必须项或排除项要读经历时取必须项里最低的一条，都没有时取加分项里最高的一条，与行尾、浮层里的分数是同一次计算；排除项拿不准不改写匹配分，同分时没有疑点的排在前面，另挂「排除项待确认」。
3. **批量请求，逐段交付**

   [核验入口](../src/surfaces/http/search-verify.ts) 使用无状态 SSE。`conclusion` 已记录可恢复的进度，断开时应释放订阅，无需登记 `run`。请求和事件字段见 [接口说明](../README.md#经历核验)。

   - **队列**按 `queueOrder` 现算。标签页按搜索轮次和筛选条件只保存游标与队列指纹。自动补读只初始化位置，同一队列只有「继续搜索」能移动游标。已保存的结论决定哪些人需要核验。到末尾再折返，避免反复失败的人挡住后面的人。顺序变化时旧位置失效。
   - **调度**由 [verify.ts](../src/agents/search/verify.ts) 处理。约束按待读段数从少到多核验，已确定不符就停止发起其余条件。空闲名额可立即推进下一条件的首批。后续跨人批次仅在前序跨人请求还能提供同条件经历时等待合批。加分项只影响排序。
   - **合批边界**由 [batchesOf](../src/agents/search/assess.ts) 定义。同一判据下，结构化经历可跨人，带简历原文的经历只在本人内合批。超长单段独占请求，保留全文。每段先遮蔽本人身份，跨人文本、判据与理由再按整次核验的人员范围脱敏，补问沿用同一范围。
   - **流式协议**要求网关支持 `stream=true` 和严格 JSON Schema，体检与评分共用元素定义。每个请求用互不相邻的随机三位数标记去重后的经历。完整元素按编号消费一次，允许乱序。字段不合格也要检查编号，无法识别、重复或未知的编号终止本次流。编号只能校验归属声明，无法发现模型把两个合法编号的含义对调。
   - **共享与取消**以版本、判据、段内容为键。进程内的 [singleflight](../src/kernel/concurrent.ts) 逐键交付，借用方自行核对理由的脱敏范围。无人等待或失败的键立即释放，其他订阅者可继续读取。模型并发名额保留至请求结束。
   - **恢复**只针对未交付的段，最多补问一次。传输中断合批续问，输出截断或过滤按段隔离，普通漏答或无效回答按原文同人合批、跨人逐段补问。补问不再自动重发。限流和服务故障仅允许初次请求的传输层重试，鉴权拒绝停止整次核验。
   - **写入**按完整结论合并短事务，进度以 [数据库实际保留的结论](../src/capabilities/search/judged.ts) 为准。后到结果只能补齐同判定缺少的分数和摘录。并发首写的理由若超出本次脱敏范围，持锁修正理由。判定不同则清除理由。已保存的结论不因后续坏项、断流或写入失败撤回。
   - **诊断**：`model_call` 记录调用结果，`assessment` 仅在核验遇到异常或补问时记录分类计数，不记判据、经历、模型输出或人员标识。
   - **名单与计数**分别由 `standingOf` 和整个人的完成状态决定。首位新人确认后页面立即重取名单，后续合并刷新，结束或意外断开再取一次。名单与详情共用最近一次成功读取的快照。读取失败只刷新名单，不重新核验。`done = confirmed + excluded + failed`，仍在读加分项的人可以已入榜但尚未计入 `done`。
   - [合成回归](../tests/verify-latency.test.ts) 验证同批首条提前可见、并发与多条件合批。线上可用 `Server-Timing: plan` 和浏览器 `verify.*` 耗时区分取计划、首个确认通知与实际渲染，首行渲染仅在初始名单为空时计量。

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
   - `workspace`（`copilot`，含联系纪要整理；不再设独立 `TOUCH_*`）：应用服务器先遮蔽身份，再发送当前账号可见的业务事实、清单和联系纪要。本地可回退 `LLM_*`，生产须指独立合规端点；非 UI 通道（`copilot` / `mcp`）取/执行只读能力在类型上强制必传 `zone`。
     - [TurnCodec](../src/agents/workspace/codec.ts) 每轮按当前账号重新核对档案。全站助手与单人纪要共用 [UserWords](../src/agents/workspace/user-words.ts)，按用户原话中的每处提及签发临时引用。相同写法不能决定人选。姓名、工号可在本地查人，候选列表由服务端按查询结果生成。只有查到的人员和可接手的同事能成为操作目标。仅在本地生成草稿时恢复业务词，联系方式由用户在完整原话中点选。个人资料先复用全来源登记值遮蔽，再由本地识别器和联系方式规则处理自由文本。模型上一步的参数、草稿纠错重答也要复核。预检目标、差异与提醒只交给页面。
     - 配置查询理解时，助手只通过 `ask_search` 搜人。受保护的原词由 `search_turn.private_terms` 沿搜索链继承。[SearchTerms](../src/capabilities/search/terms.ts) 为搜索模型重新编号，条件解析和校验后才将引用作为字面值绑定到条件树，不把原词拼入 SQL。追问、复制、重试和经历核验沿用保护词，核验缓存版本包含词集摘要。未配置查询理解时只提供本地关键词搜索。
     - 助手模型引用仅在一次运行中有效。回复流和定稿以正文中的 UTF-16 区间记录人员引用，重放时按当前权限刷新。已失权的人员引用和受影响的操作行会被隐藏，剩余待办重新预检。原文出处只存用户消息编号和 UTF-16 区间，展示完整原话，有可靠位置时标出对应提及。用户原话和未带引用的旧正文仍在私有会话内，无法追溯其中每个姓名。独立搜索框、工作台 MCP 和离线视觉解析保持各自的出站规则。
     - 同一件事只有一份可执行提议。首次定稿的消息编号标识这件事，行键在续办、分批和可见范围变化时保持不变。跨轮续办与提交锁定同一条消息，续办在新回复定稿的同一事务中移走原卡，保留未办行和已办回执。无关的卡片互不替代。手动编辑和对话续办共用[草稿编辑逻辑](../src/capabilities/workspace/proposals.ts)，按行增删改，同轮多次修改依次累积，未提到的内容原样保留。选人和编辑在原消息锁下校验版本，已执行的同组人选不可更换。确认只接受与已保存草稿一致的操作，仍按当前权限核验整批摘要。批次幂等键绑定原提议、条目和实际操作。
     - `revise_touch` 只传变化，缺省保持原值，显式空值用于清除日期和意向。持锁读取最新记录并合并、校验。助手只能用 `appendNotes` 追加备注。旧提议里未执行的整份备注替换需要重新整理，其他行可照常办理。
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
| `Predicate` 条件树规范化、否定空值三值等价性、严格拒收畸形条件与旧条件 `legacy` 停用保留、`assess` 前缀索引 `EXPLAIN` 验证、累计时长门槛的上下限、名单 / 不符 / 未读三分、核验先后与结论无关、同样的事实与结论在各处结果相同、合批脱敏与短路、中断恢复与队尾折返、拒绝后立即停手、排序与分数同源 | [`predicate`](../tests/predicate.test.ts)、[`verdict-lookup`](../tests/verdict-lookup.test.ts)、[`verification`](../tests/verification.test.ts)、[`rank`](../tests/rank.test.ts)、[`execute`](../tests/execute.test.ts)、[`assess`](../tests/assess.test.ts)、[`search-verify`](../tests/search-verify.test.ts)、[`verify-recovery`](../tests/verify-recovery.test.ts)、[`search-determinism`](../tests/search-determinism.test.ts)、[`person-standing`](../tests/person-standing.test.ts)、[`turn-verify`](../tests/turn-verify.test.tsx) |
| 统一内容寻址 `conclusion`、四级全局锁序与双连接并发无死锁/不误删外部资料、查看者无关全来源 `blindRedactors` 脱敏、确定性逐页 PDF 流水线 | [`lock-order`](../tests/lock-order.test.ts)、[`derivation-state`](../tests/derivation-state.test.ts)、[`contact`](../tests/contact.test.ts)、[`understand-privacy`](../tests/understand-privacy.test.ts)、[`external-derive`](../tests/external-derive.test.ts)、[`talent-import`](../tests/talent-import.test.ts) |
| 单趟 `Operation` 持锁验指纹防漂移、`ops_hash` 幂等回执、全渠道非空事务写审计与幂等资源查看审计、纯净三层能力格与 RLS 隔离 | [`workspace-ops`](../tests/workspace-ops.test.ts)、[`workspace-mcp`](../tests/workspace-mcp.test.ts)、[`audit`](../tests/audit.test.ts)、[`capabilities`](../tests/capabilities.test.ts)、[`search-snapshot`](../tests/search-snapshot.test.ts)、[`profile-visibility`](../tests/profile-visibility.test.ts)、[`modules-server`](../tests/modules-server.test.ts) |
| 纯粹 `run` 总线（消息只存定稿、`foldCopilotEvents`、`run.signal` 与停机中止）、AI Telemetry 与退避/预算、前端单一分栏与多形态 UI 收敛、`doctor` 体检与优雅停机 | [`run`](../tests/run.test.ts)、[`copilot-reply`](../tests/copilot-reply.test.ts)、[`ai-runtime`](../tests/ai-runtime.test.ts)、[`ai-router`](../tests/ai-router.test.ts)、[`endpoint`](../tests/endpoint.test.ts)、[`copilot-search`](../tests/copilot-search.test.ts)、[`modules-ui`](../tests/modules-ui.test.tsx)、[`doctor`](../tests/doctor.test.ts)、[`shutdown`](../tests/shutdown.test.ts)、[`disconnect`](../tests/disconnect.test.ts) |
