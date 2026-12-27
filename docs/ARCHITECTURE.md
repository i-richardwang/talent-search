# 系统架构

`talent-search` 是基于单一代码库、单一 PostgreSQL 17 实例与版本化 SQL 迁移的人才检索与寻访协作系统。核心哲学：**让模型做编译器，让确定性引擎做执行器。** 全部业务正交收敛为 **6 个一等原语**，由**零例外五层单向依赖**、**浏览器/服务端隔离线**、**三级信任区**与**可执行架构守卫**双重锁死。

---

## 一、六个正交的一等原语

| # | 原语 | 定义与不变量 | 核心实现 |
| --- | --- | --- | --- |
| **1** | **来源（Source）** | HRIS 员工快照、PDF 简历与招聘批次均为带可见标签的 `profile_source`。`person` 退回纯身份锚点（`person_id` + 全公司口径 `is_employee`）；事实行经复合外键直属唯一来源，删来源即级联清理。 | [`schema.ts`](../src/platform/db/schema.ts)、[`profile.ts`](../src/capabilities/ingestion/profile.ts)、[`publish.ts`](../src/capabilities/pool/publish.ts)、[`sync.ts`](../src/capabilities/corpus/sync.ts) |
| **2** | **可见标签（Visibility）** | 人员资料仅 `public` 与 `org(org_path)`（HRIS 恒为 `org`，空路径仅 `*` 可见），寻访清单仅 `private` 与 `org(org_path)`，共用 `orgContains` / `orgVisibleToViewer`。单一视图 `visible_source` 派生全部事实表的 RLS 策略。 | [`access.ts`](../src/platform/db/access.ts)、[`schema.ts`](../src/platform/db/schema.ts) |
| **3** | **结论（Conclusion）** | 生成式模型纯函数输出（`assess`、`extract`、`align`、`review`、`resume_parse`）统一按 `(kind, fn_version, input_key) → output` 存入 `conclusion`（`assess` 用可前缀扫描的 `criterionKey:segmentContent` 键与部分索引）。核验代数将 `status` 与 `complete` 拆为正交双分量。 | [`conclusion.ts`](../src/platform/db/conclusion.ts)、[`verdict.ts`](../src/capabilities/search/verdict.ts)、[`verification.ts`](../src/kernel/search/verification.ts)、[`locks.ts`](../src/platform/db/locks.ts) |
| **4** | **运行（Run）** | 带租约（`lease_until`）与取消位（`cancel_requested_at`）的 `run` 配只追加单调序号 `run_event`。统一承载站内助手、搜索编译、后台语料任务与简历导入；`copilot_message` 只存定稿，进行中状态由 `foldCopilotEvents` 折叠渲染与恢复；`run.signal` 全链路贯通并接入优雅停机，读取永不改库。 | [`run.ts`](../src/platform/db/run.ts)、[`event-stream.ts`](../src/surfaces/http/event-stream.ts)、[`run-stream.ts`](../src/routes/-lib/run-stream.ts) |
| **5** | **操作（Operation）** | 每项业务写命令全仓只有唯一事务内函数 `execute(tx, actor, op)`：预检在事务内真做一遍算对照与 `digest` 后 `ROLLBACK`；提交按主体有序加锁、持锁单趟真做并校验 `digest`（漂移即回滚），通过后同事务落审计与含 `ops_hash` 的 `operation_commit` 后原子 `COMMIT`。 | [`executor.ts`](../src/capabilities/executor.ts)、[`registry.ts`](../src/capabilities/registry.ts)、[`commit.ts`](../src/capabilities/workspace/commit.ts) |
| **6** | **条件树（ConditionTree）** | 模型提交的 SQL 经 `libpg-query` 解析下沉为封闭 `Predicate` 树（畸形拒绝，否定谓词统一 `includeNull`）。执行用参数化 SQL 与中文说明均为同一棵树的无损投影；关键词与 AI 自然语言共享同一条不可变 `search_turn` 链。 | [`predicate.ts`](../src/kernel/search/predicate.ts)、[`predicate-sql.ts`](../src/platform/db/predicate-sql.ts)、[`predicate-explain.ts`](../src/kernel/search/predicate-explain.ts) |

---

## 二、架构全景

```mermaid
flowchart TB
    subgraph Shell["界面壳与外部调用方"]
        Web["TanStack Start 应用<br/>routes / components"]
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
        ResumeAgent["逐页 PDF 视觉解析（offline-pii）"]
        CorpusAgent["语料求解器（blind）"]
    end

    subgraph L3["3 · capabilities（确定性领域能力与能力内核）"]
        KernelCap["Capability Kernel · catalog · executor"]
        Domains["search · corpus · ingestion · pool · people · sourcing · workspace · admin"]
    end

    subgraph L2["2 · platform（基础设施、迁移与安全原语）"]
        AiRt["AI 运行时 · 信任区路由 · Telemetry"]
        PgPrim["版本化迁移 · 只读启动校验 · RLS · Predicate SQL · Conclusion · Run"]
        Infra["Better Auth · 个人令牌 · 审计 · pg-boss · 原件存储 · 优雅停机"]
    end

    subgraph L1["1 · kernel（前后端共用纯契约与纯代数）"]
        Pure["Predicate · 核验代数 · 能力格 · 信任区 · 脱敏与联系清洗 · DomainError"]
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

## 三、五层零例外 DAG 与浏览器边界

`src/` 严格单向向下依赖（含 `import type`），全部边界由 [`tests/architecture.test.ts`](../tests/architecture.test.ts) AST 静态守卫：

| 层 | 位置 | 职责 | 硬禁令 |
| --- | --- | --- | --- |
| **1. 核心层** | `src/kernel/` | 纯类型、纯校验与纯代数 | 禁引 `server-only`、数据库、Node 内置模块、AI SDK 或层外模块 |
| **2. 平台层** | `src/platform/` | `db/`、`ai/`、`auth/`、`audit/`、`jobs/`、`storage/`、`http/`、`runtime/` | 禁反向引用能力层；`schema.ts` 不含 `server-only` |
| **3. 能力层** | `src/capabilities/` | 确定性领域服务与 Capability Kernel（外部候选人入库发布归属 `pool/publish.ts`） | 禁发生成式模型调用；`corpus/` ↔ `search/` 互不引用；`corpus/` ↛ `ingestion/`；`ingestion/` ↛ `pool/` |
| **4. 智能体层** | `src/agents/` | 唯一允许调用 [`platform/ai/runtime.ts`](../src/platform/ai/runtime.ts) 的层 | 禁被下层反向引用 |
| **5. 入口层** | `src/surfaces/` | `rpc/`、`http/`、`mcp/`、`jobs.ts` | 禁引 `platform/db/`；`rpc/` 仅引 `capabilities/`、`agents/`、`kernel/` 与 `platform/auth/access.ts`；`routes/api/` 只转发到 `surfaces/`（认证路由转发至 `platform/auth/auth.ts`） |
| **6. 界面壳** | `src/routes/`（非 `api/`）、`src/components/` | 页面与跨页组件 | **仅允许引用 `src/kernel/` 与 `src/surfaces/rpc/`**（含 `import type`） |

---

## 四、核心引擎与运行时不变量

### 1. 版本化 SQL 迁移与零 DDL 运行时

- **三处同源**：生产（`bun run db:migrate`）、演示（`bun run demo`）与隔离测试共用 [`migrations/`](../migrations/) 与 [`src/platform/db/migrations.ts`](../src/platform/db/migrations.ts)（SHA-256 校验，已执行禁止篡改，按模块路径向上定位）。
- **零 DDL Web 运行时**：[`src/platform/db/ready.ts`](../src/platform/db/ready.ts) 在首次读取前只做只读核验（迁移版本、校验和、门控视图、RLS 策略完整性与角色 `SET` 权限），在线进程无需 `CREATEROLE` 或 DDL 权限。
- **漂移与升级守卫**：[`tests/migrations.test.ts`](../tests/migrations.test.ts) 核对 `schema.ts` 与迁移后结构零漂移，历史跨版本数据保真升级测试独立维护于 [`tests/migrations-upgrades.test.ts`](../tests/migrations-upgrades.test.ts)。

### 2. AI 运行时与计量

[`src/platform/ai/runtime.ts`](../src/platform/ai/runtime.ts) 统一处理请求时限、退避重试与用量计量；`model_call` 只记配置、耗时、用量与故障分类，不记业务明文。

| 原语 | 适用场景 | 调用方 |
| --- | --- | --- |
| `runStructuredStream` | 按完整数组元素流式交付并校验结束原因，中断时保留已交付项 | 经历核验（`assess`） |
| `runStructured` | 强制工具提交 + Zod/`accept()` 校验 + 定向自纠 | 语料抽取/对齐/整理、PDF 视觉解析、联系纪要草稿 |
| `runAgent` | 依赖中间观测的多步探索；工具未捕获异常直接停掉整次对话并原样抛出，可改写错误须写进返回值 | 查询编译（`understand`）、站内助手（`copilot`，动态上下文随末条用户消息发送以保前缀缓存） |

- `endpointPolicy` 管单次 HTTP 超时与重发；多步对话另设宽松总时限兜底（助手总时限包得住它等待的那次完整编译）。
- 故障如实分为 `unreachable`、`timeout`、`rejected`；合并外部 `signal` 时优先识别超时，流式截断不视作完成。
- `*_THINKING_PARAM` 每档只发一种写法，错值直接报错；思考开关进入核验结论版本指纹，开关结论互不混用。

### 3. 搜索全链路与确定性核验

- **条件树与语义分离**：AI 搜索提交经 `sandbox.ts` 一次性解析为封闭 `Predicate` 树（无法无损投影中文说明或畸形条件一律拒绝）；关键词表单在核心层直构同一种条件树，共用同一条 `search_turn` 链。条件内容与用法（`must`/`boost`/`exclude`、停启用）分离，用法切换不丢失判据；列取值策略统一在目录声明（封闭枚举、有序档位、自由填写守 `BLIND_MIN_PEOPLE`）。
- **单一文字源与双处存储**：经历登记的文字由 [`registeredTexts`](../src/kernel/experience.ts) 唯一定义，保证可搜即所读；五路短文字（`role`/`title`/`skill`/`department`/`company`）去重入 `phrase` 词典，第六路 `description` 简历原文不入无 RLS 的 `phrase`，仅在 `experience.description` 就地匹配。未解析或失败不丢登记文字；`department`/`company` 不进词表。
- **确定性召回与两态结果**：召回按 `catalog.experience` 统一去重并只看个人自己写了什么，与库里人数、查看者无关；不带 `criterion` 且未自限 `h.route` 的按词排除默认只认 `role`/`title`/`skill`（执行时推导、不改落库条件）。`SearchOutcome` 严格区分列出名单（含真 0 人）与列不出（`unlisted`，无 `total` 字段，由 HR 决定是否收窄）。有必须项且多条主张时先定人再取经历。
- **唯一事实与现算派生**：底层只有当前快照下的经历 `E` 与部分缓存的结论 `V`（`assess` 版本指纹按入料字段、原文、日期、抽取版本与推断序列计算；变更拼接/脱敏逻辑时须手升版本）。核验顺序（`queueOrder`）不看结论；每人的去留、分数与依据由 [`execute.ts`](../src/capabilities/search/execute.ts) 的 `evaluate()` 一次算出，列表、分面、详情、清单匹配与助手查询同源复用。
- **去留与排序**：约束性判据按累计时长门槛 `M` 估计上下限（`H = 0` 当即不符、不再读其余段；`L > 0` 成立；排除项命中即踩中）。约束全部定局且未不符者入选**名单**，任一不符进**不符**，其余为**未读**；无约束判据时全员入选、加分项只排先后。名单先按匹配分（约束存在时取必须项最低分，否则取加分项最高分），同分再比结论、去不符段后的同段覆盖、命中位置与时长近因；排除项存疑不降分，同分靠后。
- **无状态流式核验（`POST /api/search/verify`）**：因进度已落盘 `conclusion` 且断开须立即停调模型，有意不登记 `run`。队列按 `queueOrder` 现算（游标由前端按轮次与筛选持有，到尾折返）。结构化经历按判据跨人合批，含简历原文的只在本人内合批，超长单段独占请求；随机三位数编号逐段交付并校验归属，进程内 `singleflight` 按 `(version, criterion, segment)` 共享并核对理由脱敏范围；仅对未交付段最多补问一次，鉴权拒绝即停。写入按完整结论合并短事务，以库内实际保留的结论为准；`assessment` 仅在异常或补问时记录分类计数，不记业务内容。

### 4. 四级全局锁序、离线语料与确定性简历解析

- **四级全局锁序（[`locks.ts`](../src/platform/db/locks.ts)）**：废除旧全局语料写者锁，跨表写事务统一使用带 `current_schema()` 的 64 位事务级建议锁：**① `syncLock` → ② `identityLock` → ③ `termLock` → ④ `phraseSharedLock` / `phraseExclusiveLock` → 业务行**。
  - 写入经历与说法的业务事务（含全部外部资料发布与导入写路径）在取业务行锁前先按 `identityLock → phraseSharedLock` 守序；孤立说法回收 `pruneOrphanPhrases` 抽离为独立短事务（仅持 `phraseExclusiveLock`），消除 AB-BA 死锁。
  - HRIS 同步在事务外读取构建，写事务持 `syncLock → identityLock` 仅定向清理本次失去人事资料的孤儿 `person`。
- **结论版本分层**：在线强一致（`assess`、`resume_parse`）将模型名编入 `fn_version`；离线大语料（`extract`、`align`、`review`）按语义版本与提示词/目录指纹失效，模型名记于 `model` 列。
- **确定性简历流水线**：[`resume-parser.ts`](../src/agents/ingestion/resume-parser.ts) 确定性读全页文字（≤6 页全图，>6 页补扫低字数页并分批合并），透传 `run.signal`，按 PDF SHA-256 缓存于 `conclusion`。
- **轻量词表与统一联系日**：退役 `EMBED_*`，近邻靠字符二元组重叠与共现统计。`person_touch` 落盘 `recorded_day`，全系统有效联系日统一为 `coalesce(touched_at, recorded_day)`。

### 5. Capability Kernel、纯粹运行总线与前端收敛

- **Capability Kernel**：查询与命令按 `(部署模块, 账号能力, 通道, 信任区)` 动态裁剪 Schema（非 UI 通道 `zone` 类型期必填）；删除与管理类命令类型级锁死 `["ui"]`。写命令单趟执行并持锁验 `digest`（漂移即回滚返回最新预检），幂等回执按 `current_schema()` 锁键并校验 `ops_hash`。
- **纯粹运行总线**：`copilot_message` 仅允许 `done` / `stopped` / `failed` 终态，进行中流与崩溃恢复统一由 `run` + `run_event` 与 `foldCopilotEvents` 承担；优雅停机主动中止活跃运行。
- **前端收敛**：根布局缓存当前账号与部署信息；单一运行订阅承载编译与助手 SSE（带 `afterSeq` 续传与心跳），助手会话仅归属当前标签页；[`app-layout.tsx`](../src/components/ui/app-layout.tsx) 以单一断点与容器查询统一全站主从分栏与聚焦详情。

---

## 五、四维纵深安全与审计模型

1. **三级模型信任区（[`trust-zones.ts`](../src/kernel/trust-zones.ts)、[`router.ts`](../src/platform/ai/router.ts)）**：
   - `blind`（`understanding` / `assess` / `extract` / `align` / `review`）：按文字作者定界，禁跨区借用端点。

     | 文字来源 | 出站规则 |
     | --- | --- |
     | 系统说明、封闭枚举、档位表、公司知识字典 | 直接进 |
     | 模型/判定方产出（既有判据、`term.coined`、已脱敏原文抽出的技能） | 直接进 |
     | 查看者原话与主动点选词 | 直接进（联想只给有权限 HR，不设人数门槛） |
     | 库中某人写下的文字 | 带人整段经查看者无关的 [`blindRedactors`](../src/platform/db/blind-redactors.ts) + [`blindRedactor`](../src/kernel/redaction.ts) 聚齐该人全来源登记值与 NFKC 兜底逐人遮蔽；无人的聚合列表与自由取值须至少 `BLIND_MIN_PEOPLE = 2` 位不同人员写过（快照内判定一次） |

   - `workspace`（`copilot`，含联系纪要整理；无独立 `TOUCH_*`）：本地可回退 `LLM_*`，生产须指独立合规端点；非 UI 通道只读能力必传 `zone`。
     - 助手与单人纪要共用本地识别器与全来源登记值遮蔽，识别失败停止发送；按用户原话每处提及签发当轮临时引用，仅查到的人员与同事可作操作目标，联系方式不自动回填（由用户在完整原话中点选）。
     - 助手发起 AI 搜索经 `ask_search`，受保护原词由 `search_turn.private_terms` 沿链继承并经 `SearchTerms` 重新编号，条件解析后才以字面值绑定（核验缓存含词集摘要），未配查询理解时退回本地关键词搜索。
     - 回复中的人员引用按 UTF-16 区间记录并随当前权限刷新（失权引用与受影响操作行自动隐藏）；同一件事只有一份可执行提议，手动编辑与对话续办共用[`proposals.ts`](../src/capabilities/workspace/proposals.ts) 并在消息锁下校验版本；`revise_touch` 仅传变化、助手仅允许 `appendNotes` 追加备注。
   - `offline-pii`（`resume`）：仅发往 `RESUME_*`，绝不回退；入库前经 [`contact.ts`](../src/kernel/contact.ts) 精确剥离联系方式。
2. **纯净三层能力格（[`modules.ts`](../src/kernel/modules.ts)、[`auth.ts`](../src/kernel/auth.ts)）**：`deploymentAbilities ∩ accountAbilities ∩ channelAbilities`，无外挂布尔补丁。
3. **行级隔离（RLS）与模块门控**：全部业务读取经 `withReadSnapshot` / `withCorpusSnapshot` 声明 `Scope` 与 `talent.modules` 并切至 `talent_reader`；事实表 RLS 派生自 `visible_source`，寻访清单复用 `orgVisibleToViewer`；`copilot_session`、`operation_commit` 及 `run_visible` 下的 `copilot` / `resume_import` 记录（`0013_run_visible_private.sql`）严格仅发起人可见、不开放 `*` 范围。`withAuditSnapshot` 全库 AST 锁死仅 `snapshot.ts` 与 `audit.ts` 两处。
4. **单一审计出口与事务审计（[`audit.ts`](../src/platform/audit/audit.ts)）**：全仓仅此一处可写 `audit_event`（AST 锁死），只追加不修改；除 `derive-read` 外强制非空 `channel`（`ui`/`copilot`/`mcp`/`system`）与 `token_id`。写操作与业务变更同事务提交审计；单资源查看按 `(user_id, action, resource_type, resource_id, access_day)` 幂等落盘（审计失败则请求失败）；外部令牌批量返回非空名单前前置审计。

---

## 六、单代码多形态部署装配

预置形态与配置见 [README.md](../README.md#部署形态)。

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

- 在职员工入职前的外部经历属于 `core`；`pool` 隔离非在职外部候选人来源、原件、联系记录、跟进人与历史面评。
- 全部形态共用同一套表结构与迁移，关闭模块后数据在库内保留但经 RLS 与能力格完全不可见；引用停用模块的历史条件结构化标为 `disabledConditions` 并支持一键移除重搜。

---

## 七、可执行架构守卫

全部架构不变量纳入 `bun run verify`（Biome 检查、TypeScript 类型检查、隔离测试与生产构建），核心守卫入口如下：

- [`tests/architecture.test.ts`](../tests/architecture.test.ts)：五层单向依赖、浏览器/服务端边界、`corpus`↔`search` / `corpus`↛`ingestion` / `ingestion`↛`pool` 绝缘、生成式调用仅限 `agents/`、`kernel/` 纯净、`surfaces/rpc/` 边界、`withAuditSnapshot` 仅两处、单一 `auditEvent` 写出口、单一 `execute` 命令契约。
- [`tests/migrations.test.ts`](../tests/migrations.test.ts)（含独立拆分的 [`tests/migrations-upgrades.test.ts`](../tests/migrations-upgrades.test.ts)）：版本化迁移引擎、模块相对路径定位、校验和防篡改、`schema.ts` 与迁移后库零漂移、历史跨版本数据保真升级与零 DDL 运行时校验。
- [`tests/rls-boundaries.test.ts`](../tests/rls-boundaries.test.ts)：RLS 隔离、私有表与 `run_visible` 禁止 `*` 越权、模块门控边界验证。
- [`tests/lock-order.test.ts`](../tests/lock-order.test.ts)：四级全局锁序、外部资料写路径守序与双连接并发无死锁回归。
- `tests/pii_worker_test.py`：由 `bun run test` 在本地 PII Python 环境就绪时自动串联运行，校验本地识别器 worker 行为。
