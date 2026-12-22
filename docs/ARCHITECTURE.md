# 系统架构

`talent-search` 是一套基于单一代码库、单一 PostgreSQL 17 实例与版本化 SQL 迁移的人才检索与寻访协作系统。

整套系统围绕一条统一哲学构建：**让模型做编译器，让确定性引擎做执行器。** 在此之上，全系统的复杂业务被正交收敛为 **6 个一等原语**，由**零例外五层单向依赖**、**浏览器/服务端隔离线**、**三级信任区**与**可执行的架构测试矩阵**静态与运行期双重锁死。

---

## 一、六个正交的一等原语

整个产品不再按模块各自发明状态机、缓存、预检与权限判断，而是由六个彼此正交的原语组合推导出全部能力：

| # | 原语 | 数学定义 | 核心实现 |
| --- | --- | --- | --- |
| **1** | **来源（Source）** | HRIS 员工快照、PDF 简历与招聘批次地位完全平等，均是一份带强类型档案列与可见标签的 `profile_source`。`person` 退回纯身份锚点（`person_id` + 全公司口径 `is_employee`）；身份、教育、经历、雇佣与面试记录各自通过复合外键直属唯一一份来源，删除来源即级联清理其事实。 | [`schema.ts`](../src/platform/db/schema.ts)、[`profile.ts`](../src/capabilities/ingestion/profile.ts)、[`sync.ts`](../src/capabilities/corpus/sync.ts) |
| **2** | **可见标签（Visibility）** | 只有 `public`、`org(org_path)`、`private` 三种口径与唯一判定谓词 `orgContains`。HRIS 资料的“任职部门落在账号范围内”与外部资料的“指定组织可见”数学上是同一个谓词；全库唯一视图 `visible_source` 派生出所有事实表的行级安全策略。 | [`access.ts`](../src/platform/db/access.ts)、[`schema.ts`](../src/platform/db/schema.ts) |
| **3** | **结论（Conclusion）** | 凡生成式模型对内容的纯函数输出——经历核验（`assess`）、能力抽取（`extract`）、序列对齐（`align`）、词表归类（`review`）、PDF 视觉解析（`resume_parse`）——统一按 `(kind, fn_version, input_key) → output` 存入不可变/可覆盖的 `conclusion` 表。无全局写者锁，任意并发安全；核验代数将「已知最佳结论（`status`）」与「是否读全（`complete`）」严格拆为两个正交分量。 | [`conclusion.ts`](../src/platform/db/conclusion.ts)、[`verification.ts`](../src/kernel/search/verification.ts)、[`solver.ts`](../src/agents/corpus/solver.ts) |
| **4** | **运行（Run）** | 一行带租约（`lease_until`）与取消位（`cancel_requested_at`）的 `run` 状态，配一张只追加的单调序号 `run_event` 事件表。统一承载站内助手、搜索编译、后台语料任务与简历导入；本进程内存快路径推送 + 跨实例/断线按 `afterSeq` 从库续读，读取永不改库，重启与多实例天然无状态。 | [`run.ts`](../src/platform/db/run.ts)、[`run-sse.ts`](../src/surfaces/http/run-sse.ts)、[`run-stream.ts`](../src/routes/-lib/run-stream.ts) |
| **5** | **操作（Operation）** | 每项业务写操作全仓只有**一个事务内函数 `execute(tx, actor, op, options)`**。**预检**即整批在单一事务中逐项 `SAVEPOINT` 试做并计算对照摘要后无条件 **`ROLLBACK`**（批内后项天然可见前项效果）；**提交**在同一事务内校验摘要一致、逐项 `SAVEPOINT` 落库、写入渠道审计与幂等回执 `operation_commit` 后原子 **`COMMIT`**。 | [`executor.ts`](../src/capabilities/executor.ts)、[`registry.ts`](../src/capabilities/registry.ts)、[`commit.ts`](../src/capabilities/workspace/commit.ts) |
| **6** | **条件树（ConditionTree）** | 模型仍写最熟悉的 SQL，但提交时经 `libpg-query` 解析并下沉为封闭、强类型的 `Predicate` 谓词树（不能无损投影中文说明的 SQL 当场退回重写）。执行用参数化 SQL 与面向 HR 的中文说明均为这棵树的两个全函数无损投影；关键词表单与 AI 自然语言共享同一条不可变 `search_turn` 链。 | [`predicate.ts`](../src/kernel/search/predicate.ts)、[`predicate-sql.ts`](../src/platform/db/predicate-sql.ts)、[`predicate-explain.ts`](../src/kernel/search/predicate-explain.ts) |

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
        SearchAgent["搜索编译器 & 单人核验（blind）"]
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

- **三处同源**：生产部署（`bun run db:migrate`）、演示环境（`bun run demo`）与所有隔离集成测试（[`scripts/evaluation/database.ts`](../scripts/evaluation/database.ts) 的临时 schema）运行同一份迁移引擎与同一批 SQL 文件，已执行的迁移禁止篡改。
- **零 DDL Web 运行时**：[`src/platform/db/ready.ts`](../src/platform/db/ready.ts) 在进程首次读取前执行纯只读核验（检查迁移版本、校验和、门控视图、RLS 开关与策略完整性，以及 `session_user` 对 `talent_reader`/`talent_query` 的 `SET` 权限）。线上 Web 进程不再执行 `CREATE ROLE`、`GRANT` 或 `ALTER POLICY`，数据库账号无需 `CREATEROLE` 或 DDL 权限。
- **结构漂移守卫**：[`tests/migrations.test.ts`](../tests/migrations.test.ts) 逐项比对 `schema.ts` 与迁移后数据库的表、列、约束、索引、视图定义与 RLS 策略条件，并对每次跨版本升级做真实数据保真验证。

### 2. AI 编译器运行时与计量

统一运行时 [`src/platform/ai/runtime.ts`](../src/platform/ai/runtime.ts) 按任务本质提供两种原语，并统一注入全抖动指数退避、末尾多余括号修复（`trailingBrackets`）、网关 `stream_options` 兼容降级、可配采样温度与结构化 Telemetry 计量（`profile`、`zone`、`model`、`steps`、`inputTokens`、`outputTokens`、`cachedTokens`、`latencyMs`、`retries`、`repaired`、`fault`，不记录业务明文）：

| 原语 | 适用场景 | 调用方 |
| --- | --- | --- |
| **`runStructured`** | 单步结构化编译（强制工具提交 + Zod 与 `accept()` 校验 + 定向自我修正，含 0/多工具调用纠偏） | 经历核验（`assess`）、内置语料单条并发抽取/对齐/词表整理（`corpus/solver`）、确定性逐页 PDF 视觉解析（`resume-parser`）、联系纪要草稿（`touch-draft`） |
| **`runAgent`** | 依赖中间观测的多步探索 | 查询编译（`understand`，只读工具并行、`submit` 串行、总预算上限与 `tooBroad` 硬拒绝）、站内 AI 助手（`copilot`，动态上下文随最新用户消息发送以保护系统提示词前缀缓存） |

### 3. 搜索全链路：条件树编译 → 确定性秒出名单 → 视口按人核验

1. **单一条件树与单链搜索**：
   - AI 搜索由 `understand` 作为 `search_compile` 运行推进（`GET /api/search/compile` SSE 流式推送轨迹、`DELETE /api/search/compile` 随时中止），提交时 `sandbox.ts` 一次性解析 SQL 为封闭 `Predicate` 树；无法无损翻译为中文说明的写法当场拒绝重写。
   - 关键词搜索在前端/核心层直接构造 `Predicate` 条件树，写入同一条 `search_turn` 链，下一轮可直接用自然语言追问或由 AI 助手接手微调。
2. **确定性执行与统一排序代数**：
   - `execute.ts` 在同一授权快照内由 `predicate-sql.ts` 生成参数化 SQL（匹配经历以数组参数传入，无需每请求建临时表 `hit`），在 `talent_query` 角色下执行；`catalog.experience` 自动对跨来源同 `content_key` 经历去重，并在不读公司列时保持规划器连接消除。
   - 排序（[`rank.ts`](../src/capabilities/search/rank.ts)）与核验（[`verification.ts`](../src/kernel/search/verification.ts)）共享同一套 `claimStatusOf` / `personStatusOf` 代数：候选集、总数与分面严格缓存透明；打分阶段剔除已判 `unfit` 段的工龄/近因与加分贡献，`borderline` 连续使用其 1–100 分值，`must` 全不符与带判据 `exclude` 命中完全对偶沉底。
3. **双分量核验与显式重验**：
   - 每条带判据条件同时产出 `status`（已知最佳结论：`fit`/`borderline`/`pending`/`unfit`/`absent`）与 `complete`（该条件全部命中段是否均已核验）。`needsVerification` 检查 `!complete`，彻底杜绝“已有 `borderline` 缓存时漏核其余未读段”的缓存不透明漏洞。
   - `POST /api/search/verify` 无状态流式逐人推送 `person`（含人员结论与逐段结论，与刷新态严格同构），支持 `force: true` 按人强制重验并覆盖 `conclusion` 缓存，单人超时在 `assessGate` 放行后计时，进程内由 `singleflight` 合并相同核验。

### 4. 离线语料、确定性简历解析与无锁并发

- **无全局写者锁**：因为每份来源独占其事实行且所有模型产物写入内容寻址 `conclusion` 表，旧的全局 `CORPUS_LOCK` 已彻底删除。在线联系、跟进、寻访清单与简历上传仅使用普通行锁短事务 `withTransaction`；HRIS 同步在锁外完成数据提取与构建，仅在短写事务内持有 schema 级 `talent_sync` 锁。
- **确定性简历流水线**：[`resume-parser.ts`](../src/agents/ingestion/resume-parser.ts) 确定性读取 PDF 全部页文字（≤6 页全页配图，>6 页对低字数扫描页配图并按每批 ≤6 图分段合并），以强类型 `resumeSchema` 发起 `runStructured`，结果按 PDF SHA-256 缓存在 `conclusion`（文件经 10 分钟宽限期回收时同步清理）。
- **轻量词表归一化**：全面退役独立的 `EMBED_*` 向量服务，词表近邻直接由字符二元组重叠与经历共现统计在毫秒内完成，审查判定以有预算的小批并发写入 `conclusion`。

### 5. Capability Kernel、统一运行总线与单一前端壳

- **Capability Kernel（`catalog.ts` + `executor.ts`）**：
  - 全部查询与命令按 `(部署模块, 账号能力, 通道, 信任区)` 动态裁剪 Schema 与权限（彻底去除旁路标志 `Actor.canWrite`）；删除与管理类命令类型级锁死 `["ui"]`。
  - 写命令统一为单一事务内 `execute`：预检经 `withDryRun` + 逐项 `SAVEPOINT` 试做返回对照与 SHA-256 摘要后回滚；提交经 `commitWithin` 复算核验摘要（防止预检后数据漂移或未确认接管保护期）、同事务落审计与 `operation_commit` 幂等回执（AI 助手提议确认与业务写入同事务提交，永不僵死）。
- **前端三件套收敛**：
  1. **路由加载与精准刷新**：`__root__.tsx` 客户端缓存 `currentUser()` 与 `deployment`，消除导航与切人瀑布；服务端 [`history.ts`](../src/capabilities/workspace/history.ts) 统一分页合并对话与独立搜索历史；写操作后通过 [`refresh.ts`](../src/routes/-lib/refresh.ts) 精准刷新受影响列表与同屏详情。
  2. **单一运行订阅**：[`run-stream.ts`](../src/routes/-lib/run-stream.ts) 统一订阅编译与助手 SSE（带 `afterSeq` 续传与 15s 心跳），助手会话严格归属当前标签页，杜绝跨标签页导航劫持；后台总览页仅用单一可见性感知的 [`poll.ts`](../src/routes/-lib/poll.ts)。
  3. **单一空间分栏**：[`app-layout.tsx`](../src/components/ui/app-layout.tsx) 以 880px 单一断点与容器查询（`@md:`/`@lg:`）统一全站主从分栏与聚焦详情，删除 `/s/$turnId` 独立分栏与命令式 DOM 搬运（恢复详情 SSR），窄窗不覆写持久化导航偏好。

---

## 五、四维纵深安全与审计模型

1. **三级模型信任区（[`trust-zones.ts`](../src/kernel/trust-zones.ts)、[`router.ts`](../src/platform/ai/router.ts)）**：
   - `blind`（`understanding` / `assess` / `extract` / `align` / `review`）：系统自有经历与目录数据仅经单一精确字段脱敏器 [`blindRedactor`](../src/kernel/redaction.ts) 剔除登记姓名、工号、编号与联系方式后进入，绝不跨区借用端点。
   - `workspace`（`copilot`，含联系纪要整理；不再设独立 `TOUCH_*`）：可发送当前账号可见的姓名、清单与联系纪要；本地可回退 `LLM_*`，生产须指独立合规端点。
   - `offline-pii`（`resume`）：含完整 PII 的 PDF 文字与 PNG 仅发往 `RESUME_*` 离线端点，绝不回退；入库前经 [`contact.ts`](../src/kernel/contact.ts) 精确剥离联系方式而不误伤日期与指标数字。
2. **纯净三层能力格（[`modules.ts`](../src/kernel/modules.ts)、[`auth.ts`](../src/kernel/auth.ts)）**：
   - `effectiveAbilities = deploymentAbilities(modules) ∩ accountAbilities(account) ∩ channelAbilities(auth)`，无任何外挂布尔补丁。
3. **PostgreSQL 行级隔离（RLS）与模块门控**：
   - 所有业务读取经 `withReadSnapshot` / `withCorpusSnapshot` 声明 `Scope` 与 `talent.modules` 并切至 `talent_reader`；所有来源事实表与 `search_turn`、`copilot_session`、`copilot_message`、`run`、`run_event`、`sourcing_list`、`person_touch`、`person_owner` 均启用 RLS。`withAuditSnapshot` 全库 AST 锁死仅 `snapshot.ts` 与 `audit.ts` 两处。
4. **全渠道事务写审计 + 资源级幂等查看审计（[`audit.ts`](../src/platform/audit/audit.ts)）**：
   - `audit_event` 只追加不修改，记录 `channel`（`ui`/`copilot`/`mcp`/`system`）与 `token_id`。
   - **全部渠道（含 UI、Copilot、MCP 与命令行账号管理）的写操作**均与业务改动同事务提交审计；审计失败则业务回滚。
   - 单资源查看（人员详情、已发布 PDF、待审 PDF 原件）按 `(user_id, action, resource_type, resource_id, access_day)` 幂等落盘：审计失败仍阻断返回，同日重复刷新或预取不再灌水；外部令牌批量返回非空名单前仍前置写访问审计。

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
| 五层 0 例外向下依赖、浏览器/服务端边界、`corpus`↔`search` 与 `corpus`↛`ingestion` 绝缘、生成式调用仅限 `agents/`、`kernel/` 纯净、`surfaces/rpc/` 边界、`withAuditSnapshot` 仅两处、单一 `execute` 命令契约、零 `facts.ts`/零 `canWrite` | [`tests/architecture.test.ts`](../tests/architecture.test.ts) |
| 版本化迁移引擎、校验和防篡改、`schema.ts` 与迁移后库 862+ 对象零漂移、0001→0007 跨版本数据保真升级、Web 零 DDL 运行时验证 | [`tests/migrations.test.ts`](../tests/migrations.test.ts) |
| `Predicate` 条件树规范化与 SQL/中文双投影、`hit` 无临时表执行、单链关键词/AI 检索、核验双分量 `best × complete` 与重验、排序代数对齐 | [`predicate`](../tests/predicate.test.ts)、[`verification`](../tests/verification.test.ts)、[`rank`](../tests/rank.test.ts)、[`execute`](../tests/execute.test.ts)、[`search-verify`](../tests/search-verify.test.ts)、[`viewport-verify`](../tests/viewport-verify.test.tsx) |
| 统一内容寻址 `conclusion`、无锁并发、精确字段联系清洗与盲区脱敏（检索 + 离线解析）、确定性逐页 PDF 流水线 | [`derivation-state`](../tests/derivation-state.test.ts)、[`contact`](../tests/contact.test.ts)、[`understand-privacy`](../tests/understand-privacy.test.ts)、[`external-derive`](../tests/external-derive.test.ts)、[`talent-import`](../tests/talent-import.test.ts) |
| 事务内 `ROLLBACK` 预检与摘要防漂移、幂等 `operation_commit`、全渠道事务写审计与幂等资源查看审计、纯净三层能力格与 RLS 隔离 | [`workspace-ops`](../tests/workspace-ops.test.ts)、[`workspace-mcp`](../tests/workspace-mcp.test.ts)、[`audit`](../tests/audit.test.ts)、[`capabilities`](../tests/capabilities.test.ts)、[`profile-visibility`](../tests/profile-visibility.test.ts)、[`modules-server`](../tests/modules-server.test.ts) |
| 统一 `run` 租约与 `run_event` 续传、AI Telemetry 与退避/预算、前端单一分栏与多形态 UI 收敛、`doctor` 体检与优雅停机 | [`run`](../tests/run.test.ts)、[`ai-runtime`](../tests/ai-runtime.test.ts)、[`copilot-search`](../tests/copilot-search.test.ts)、[`modules-ui`](../tests/modules-ui.test.tsx)、[`doctor`](../tests/doctor.test.ts)、[`shutdown`](../tests/shutdown.test.ts) |
