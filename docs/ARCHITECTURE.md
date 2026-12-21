# 系统架构

`talent-search` 是一套基于单一代码库与单一 PostgreSQL Schema 的人才检索与寻访协作系统。整套架构围绕一条核心原则展开：**让模型做编译器，让确定性引擎做执行器。**

模型不直接拼写未校验 SQL、不直接执行写库操作、也不跨越数据信任边界；所有智能体都只把非结构化输入编译为**可检验的中间产物**，再交由具备行级权限、语法白名单、并发锁与声明式审计的确定性内核落地。

---

## 一、架构全景

```mermaid
flowchart TB
    subgraph Shell["界面与外部调用方"]
        Web["TanStack Start 网页应用<br/>routes / components"]
        ExtMcp["个人 AI 助手<br/>/api/mcp/workspace"]
        ExtWorker["外部解析 / 复核服务<br/>/api/mcp/{derive,review} · /api/{derive,review}"]
    end

    subgraph L5["5 · surfaces（薄入口层：仅鉴权、解析与协议投射）"]
        Rpc["RPC · rpc/*-functions.ts"]
        Http["HTTP / SSE · http/*.ts"]
        Mcp["MCP · mcp/*.ts"]
        Jobs["后台任务注册 · jobs.ts"]
    end

    subgraph L4["4 · agents（生成式模型唯一调用层）"]
        SearchAgent["纯查询编译器（blind）<br/>自然语言 → SearchSpec"]
        Assess["按人核验（blind）<br/>单人单条件 · 三态证据"]
        CopilotAgent["站内 AI 助手（workspace）<br/>多轮查证 · 提议预检 · 持久化流式执行"]
        ResumeAgent["简历视觉解析（offline-pii）<br/>按页读文看图 · 脱敏校验"]
        CorpusAgent["内置语料处理器（blind）<br/>单步结构化抽取 · 对齐 · 词表整理"]
    end

    subgraph L3["3 · capabilities（确定性领域能力与能力内核）"]
        KernelCap["Capability Kernel<br/>registry · catalog · executor"]
        Domains["领域服务：search · corpus · ingestion · people · sourcing · pool · workspace · admin"]
        QueueProto["语料待办队列 · corpus/work-queue.ts"]
    end

    subgraph L2["2 · platform（基础设施与安全原语）"]
        AiRt["AI 运行时与信任区路由<br/>platform/ai/{runtime,router}"]
        PgSec["PostgreSQL RLS · 模块门控视图<br/>libpg-query SQL 沙箱 · 语料写者锁"]
        Infra["Better Auth · 个人令牌 · 只追加审计 · pg-boss · 原件存储 · 部署装配"]
    end

    subgraph L1["1 · kernel（前后端共用纯类型与纯函数）"]
        Pure["modules · auth 能力格 · trust-zones · search 契约 · workspace-ops · resume"]
    end

    Web --> Rpc
    Web --> Http
    ExtMcp --> Mcp
    ExtWorker --> Mcp
    ExtWorker --> Http

    Rpc --> KernelCap
    Rpc --> Domains
    Http --> CopilotAgent
    Http -->|"POST /api/search/verify"| Assess
    Rpc --> SearchAgent
    Http --> QueueProto
    Mcp --> KernelCap
    Mcp --> QueueProto
    Jobs --> CorpusAgent
    Jobs --> ResumeAgent

    CopilotAgent --> KernelCap
    CopilotAgent -. "跨区脱敏调用 ask_search" .-> SearchAgent
    SearchAgent --> Domains
    CopilotAgent -. "核验前排人选" .-> Assess
    Assess --> Domains
    CorpusAgent --> QueueProto
    ResumeAgent --> Domains

    L4 --> AiRt
    L3 --> PgSec
    L3 --> Infra
    L2 --> L1
```

---

## 二、零例外五层单向依赖

`src/` 按自下而上的五层组织，依赖严格单向向下，**没有任何例外（包含 `import type`）**；`src/routes/` 与 `src/components/` 是最外层界面壳。全部边界由 [`tests/architecture.test.ts`](../tests/architecture.test.ts) 以 TypeScript AST 静态守卫。

| 层 | 位置 | 职责 | 硬禁令 |
| --- | --- | --- | --- |
| **1. 核心层** | `src/kernel/` | 前后端共用的纯契约与纯函数：模块清单、三层能力格、信任区、工作台操作结构、简历结构、搜索规格/条件/轨迹、日期与维度。数据库 JSON 列的类型标注同样源自此层 | 禁止引用 `server-only`、数据库驱动、Node 内置模块或 AI SDK |
| **2. 平台层** | `src/platform/` | `db/`（唯一 Schema、RLS 快照、权限谓词、SQL AST 沙箱、语料写者锁）、`ai/`（信任区路由与统一运行时）、`auth/`、`audit/`、`jobs/queue.ts`（纯队列原语）、`storage/`、`http/`、`runtime/deployment.ts` | 禁止反向引用能力层（含类型）；`schema.ts` 不得引入 `server-only`（供 `drizzle-kit` CJS 加载） |
| **3. 能力层** | `src/capabilities/` | 按领域划分的确定性读写服务（`search`、`corpus`、`ingestion`、`people`、`sourcing`、`pool`、`workspace`、`admin`、`quick-lookup`），以及统一声明与执行的 Capability Kernel（`registry`、`catalog`、`executor`） | 禁止发起生成式模型调用（需要时由智能体层以回调注入，如 `CorpusSolver`、`ResumeParser`）；`corpus/` 与 `search/` 互不引用 |
| **4. 智能体层** | `src/agents/` | 全系统唯一允许调用 [`platform/ai/runtime.ts`](../src/platform/ai/runtime.ts) 的层：搜索编译器、经历核验、语料处理器、简历视觉解析器、AI 助手（含进程内运行注册表）与联系纪要草稿 | 禁止被下层反向引用 |
| **5. 入口层** | `src/surfaces/` | 按协议拆分的薄壳：`rpc/*-functions.ts`（按领域拆分）、`http/*.ts`、`mcp/*.ts`、`jobs.ts` | 禁止直接引用 `platform/db/`；不承载业务规则。`src/routes/api/` 只允许转发到 `surfaces/`（认证路由转发至 `platform/auth/auth.ts`） |

---

## 三、AI 编译器模型与三类工具原语

系统拒绝把所有 AI 场景都塞进同一种多步 Agent Loop，而是按问题本质分治为**两种执行原语**与**三类工具边界**。

### 1. 两种执行原语

统一运行时位于 [`src/platform/ai/runtime.ts`](../src/platform/ai/runtime.ts)：

| 原语 | 适用场景 | 机制 | 调用方 |
| --- | --- | --- | --- |
| **`runStructured`** | 单步即可确定输出的结构化编译任务 | 强制调用唯一提交工具，通过 Zod 与确定性 `accept()` 校验；不合格返回 `Rejected(reason)` 触发有限次定向自我修正 | 单人单条件经历核验（`assess`）、联系纪要草稿（`touch-draft`）、内置语料解析与词表整理（`corpus/solver`） |
| **`runAgent`** | 必须依赖中间观测决定下一步的多步探索任务 | 统一处理信任区核验、末尾多余括号修复（`trailingBrackets`）、工具并发上限、流式事件（`AgentEvent`）与 `AbortSignal` 级联中止 | 查询理解（`understand`）、站内 AI 助手（`copilot`）、PDF 简历视觉解析（`resume-parser`） |

### 2. 三类正交的工具原语

系统内存在三类定位清晰、互不越界的工具机制，共享底层契约但不强行混装：

1. **领域能力（`src/capabilities/catalog.ts`）**：面向已认证 `Actor`、跨通道复用（`ui` / `copilot` / `mcp`）或强制写人员访问审计的业务读写原语。由 Capability Kernel 统一执行权限、信任区、Schema 裁剪与审计。
2. **编译器私有工具（`src/agents/*`）**：绑定单次编译会话内部状态的探索与提交工具——如搜索编译器的 `discover` / `find` / `probe` / `submit`（绑定当前搜索链）、简历解析器的 `read_page_text` / `view_page_image` / `submit_resume`（绑定 PDF 页状态）、AI 助手的 `propose_operations`（只做预检、不执行写入）。其中跨界复用的 `discover` 契约（Schema 与匹配词归一化）单一定义在 [`src/capabilities/search/discover.ts`](../src/capabilities/search/discover.ts)，被 `discover_catalog` 与搜索编译器共享。
3. **离线语料队列协议（`src/capabilities/corpus/work-queue.ts`）**：系统级、无个人 `Actor` 的批处理领题与交卷协议（`derive_*` / `review_*`）。内置处理器在进程内直接领题、单步结构化作答、按回执定向重答；外部脚本或 Agent 通过 `/api/mcp/{derive,review}` 与 `/api/{derive,review}` 走同一队列、回答格式与语义版本校验，不绕经内部回环 HTTP。

### 3. 查询编译与确定性检索

自然语言轮次由 `understand` 调用 `discover`、`find`、`probe` 和 `submit` 编译。提交成功后，`settleAttempt` 在一次受尝试编号保护的更新中写入不可变的 `SearchSpec`、说明和完成标志。超过 90 秒仍未完成可换号重试。关键词与手动编辑直接写入终态。编译轨迹只记录探索与提交。

`execute` 的目标是亚秒返回首屏、精确总数和分面。PostgreSQL 在同一授权快照内展开短语、按低频专词补查原文、关联已有核验结论并执行沙箱谓词。限定人员时（核验、单人匹配）原文正则先只在这些人的经历上匹配，命中的正则才核对全库频次。`rank` 按人汇总经历，依据来源、投入、时长、近因与已有结论排序和统计。原文补查权重为 0.75。已符合的经历按分数乘 1.0–1.5，待核验乘 1，边界乘 0.85，不符乘 0.15。必须项的全部证据均不符，或已确认踩中带判据的排除项，人选整体乘 0.01 排到队尾。两者对偶，都不把人移出名单，候选集、总数与分面因此不随核验结论变化，有无缓存结果一致。不带判据的排除项由 SQL 直接排除。检索全程无需调用生成式模型。

### 4. 核验结论与原文证据

[纯函数](../src/kernel/search/verification.ts)由列表、核验流和助手共用。每条带判据的启用条件按 `fit`、`borderline`、`pending`、`unfit` 的优先级汇总经历，同级选取最高分段的摘录与理由，全部不符时取首段理由。没有任何命中段的条件记为 `absent`：对必须项与排除项等同于不成立，对加分项只是没加到分，不进依据明细。

| 生效条件 | 人员结论 |
| --- | --- |
| 有必须项或带判据的排除项 | 排除项的结论先取反（符合与不符互换），再与必须项同等对待：任一不成立，人员即不符；全部成立即符合；其余有边界项则待看，否则待核验。加分项不参与 |
| 只有加分项需要核验 | 按符合、边界待看、待核验的优先级取最佳结论。全部不符或未命中时为 `neutral`：不标不符、不置灰，「隐藏不符」保留，「仅看符合」不显示 |
| 没有需要核验的条件 | 同为 `neutral`，关闭核验入口 |

`needsVerification` 检查所有条件，包含不改变人员结论的未决加分项。`failed` 单独标记请求失败，保留已有结论。

`POST /api/search/verify` 校验来源、登录与轮次归属，接收最多 32 KiB 的 `{turnId, personIds, filters?}`，每次 1–25 人，`filters` 与搜索页同一套清洗。`loadVerificationPlan` 在按搜索链授权的 RLS 快照中，对请求的人按同样的条件与筛选重算一遍名单，只为确实在名单上的人出计划，其余编号不作答。核验的段与名单证据同源：必须项与加分项只取筛选后仍计入依据的段，排除项说的是人，命中的每一段都看。只有缺失结论的可见经历需要读取全文，进入 `blind` 之前遮蔽姓名、工号、人员编号与联系方式。释放事务后再调用 `assess`，同一人的多个条件并行，每次只发送该人一条条件下的相关段；超过 6 段或 12 KiB 时按序分块、合并作答，从不截断。同一进程内对同一核验版本、判据与经历内容的并发核验合并为一次调用（[`singleflight`](../src/kernel/concurrent.ts)）：一个订阅者离开不影响其余订阅者，全部离开才取消调用，失败不缓存。进程级并发上限每次放行时现读配置（[`assess-gate`](../src/agents/search/assess-gate.ts)）。摘录必须来自简历原文连续子串，允许归一化空白，最长 120 字。业务理由最长 80 字，过滤联系方式和系统处理细节。

全局三态缓存 `experience_verdict` 的主键为核验版本、判据摘要、经历内容与解析指纹。核验版本由判定规约 `ASSESS_RUBRIC` 的摘要与模型名组成，规约或模型一变旧结论自然失配，无需迁移。每次读取须重新命中当前账号可见的经历。同一人的新结论在一条有序插入语句中写入，冲突时只补缺失分数或摘录，并回读已生效结论。SSE 先发全缓存人选，再按完成顺序发送 `person`，最后发送 `done` 汇总。`person` 同时携带人员结论与逐段结论，客户端叠加后的每一段证据与刷新后服务端重读的名单一致。单人失败独立返回，连接关闭时取消在途与排队工作。服务端不保存搜索运行表，无需心跳续租或粘性会话。

### 5. 名单、时间线与助手

[视口核验](../src/routes/s/$turnId/-lib/viewport-verify.ts)只在检索带判据且核验可用时工作。名单行进入视口上下 200px 以内才算要核验，滚动停稳约 120 毫秒后合成一批发出，每批最多 25 人；浏览器不支持视口观察时退回自动核验前 15 人。打开详情的人不等滚动，立刻单独核验。请求带上当前筛选；切换筛选时立即中止旧流、清空进行中状态，旧筛选下的结论不叠加到新名单。用户可继续核验已加载人选或重试失败项，按钮上的人数是已加载名单里真实还没核验的人数。每个搜索轮次在 React 组件内维护按人索引的结论，按条件编号和经历编号同步更新证据。流式到达只更新当前行和详情上下文，不改变行序，不触发路由重载或额外的详情查看审计。切换轮次与卸载取消请求。三种视图仅过滤已加载列表，键盘移动与勾选共用可见行，服务端总数与分面保持快照口径。

`ask_search` 编译完成后通知画布名单已就绪，再核验初排前列人选（默认 15 人）并逐人播报进度，重读带最新排序的结果；不符的人排到后面后，对补到前排的新面孔再核验一轮，不继续往下追。核验合计只占用 30 秒，到点交付已有结论，其余人保持待核验。核验不可用时仍可交付初排。只有 Copilot 对话使用下文的运行总线。

---

## 四、Capability Kernel（能力内核）

工作台所有的只读工具与业务写命令只在 [`src/capabilities/`](../src/capabilities/) 声明一次，经 [`executor.ts`](../src/capabilities/executor.ts) 按调用上下文动态投射到**网页界面**、**站内 AI 助手**与**个人工作台 MCP**。

### 1. 一处声明，按 `(Actor, Channel, TrustZone)` 动态裁剪

- **只读能力（`defineQuery`）**：声明 `module`、`ability`、`privacy`（所属信任区）、`channels`、`audit`、`readOnly`、`serial` 与按账号动态生成的 `description` / `input`。
  - 准入范围：所有投射到助手 / MCP 的查询，以及需要声明式人员访问审计的界面查询（如档案页 `people.detail`）；纯前端分页列表直接走能力层函数，避免无意义样板。
  - 界面专用能力在类型上禁止声明 `toolName` 与 `activity`；`serial: true` 与 `RunContext.artifact` 让 `copilot.ts` 通用投射循环做到零工具名特判。
- **写命令（`defineCommand`）**：声明 `module`、`ability`、`effect`（`mutate` / `destructive` / `admin`）、`channels`、`audit`（`batch` / `transactional` / `none`）、分通道 `input`、纯函数 `plan()` 与短事务 `commit()`。
  - **动态 Schema 裁剪**：`operationsSchemaFor` 与 `proposeSchemaFor` 按当前账号能力与启用模块现场组装 Zod 联合类型；未开放模块或无权限的命令连 JSON Schema 分支都不出现，从根源消除越权提议面。
  - **类型级防误删**：[`ChannelsOf<E>`](../src/capabilities/registry.ts) 在编译期将 `destructive` / `admin` 命令（删除清单、删除联系记录、删除外部资料）锁死为 `["ui"]`，并且禁止声明 `audit: "batch"`。
  - **两阶段写入**：常规修改经由 `planCommands` 在单一只读快照中收集事实并纯函数预检（输出 `ready` / `needs_confirm` / `blocked` 与前后对照 `diff`），待人工确认后由 `commitCommands` 逐项走独立短事务、独立锁执行，单项失败不影响其余项。

### 2. 声明式审计矩阵

- **读审计（`AuditPolicy`）**：`executeQuery` 在返回数据前按序写完 `view-people` 或 `search` 审计，审计失败则整次请求失败。`tokenOnly: true` 区分网页列表与外部令牌取数（令牌返回非空名单前必须前置审计）。
- **写审计（`CommandAudit`）**：
  - `batch`：经 `commitCommands`（助手确认执行 / 外部 MCP 提交）生效的项合记一条 `workspace-op` 审计；界面单次点击 `runCommand` 不重复灌水；
  - `transactional`：敏感破坏性操作在领域服务自身事务内与数据变更原子提交（如 `delete_source` 写 `talent-remove`）；
  - `none`：显式声明不写操作审计（如 `delete_list`、`delete_touch`）。

---

## 五、四维纵深安全与并发不变量

系统的安全与隐私隔离不依赖提示词自觉，而由四层正交原语共同强制：

### 1. 三级模型信任区

信任区与路由规则定义于 [`src/kernel/trust-zones.ts`](../src/kernel/trust-zones.ts) 与 [`src/platform/ai/router.ts`](../src/platform/ai/router.ts)：

| 信任区 | 可接触数据 | 模型档位 | 端点借用规则 |
| --- | --- | --- | --- |
| **`blind`** | 经历原文、岗位、目录聚合计数（严禁含姓名、工号与联系方式） | `understanding`、`assess`、`extract`、`align`、`review`、`embed` | 不跨区借用 |
| **`workspace`** | 当前账号可见的姓名、联系纪要与寻访清单 | `copilot`、`touch` | 可按档回退（本地调试便利，生产须配独立合规端点） |
| **`offline-pii`** | 含姓名与联系方式的 PDF 整页文字与页面 PNG 图像 | `resume` | 严格只读 `RESUME_*`，绝不回退任何其他档 |

- **双层校验**：调用 `runAgent` / `runStructured` 时编译期校验 `zone: ZoneOf<P>`，运行期再由 `assertZone` 复核；`queriesFor` 与 `executeQuery` 按 `zoneAllows(callerZone, query.privacy)` 拦截越区数据，违规抛 `TrustZoneViolation`。
- **跨区调用**。工作台助手与个人 MCP 经 [`askSearch`](../src/agents/search/ask.ts) 调用 `blind` 区搜索编译器时，只传递单句需求，拒绝含当前可见姓名的请求。创建搜索时通知画布运行中，编译后立即通知就绪，取消信号贯穿编译与核验。
- **单一 Copilot 运行总线**。对话保存在仅本人可见的 `copilot_session` 与 `copilot_message` 中，部分唯一索引约束每个会话同时仅一条运行中回复。[`workspace/runs.ts`](../src/agents/workspace/runs.ts) 独立于单次连接推进对话。`POST /api/copilot` 发起并订阅，`GET /api/copilot?sessionId=...` 支持刷新与跨标签页续流，`DELETE /api/copilot?sessionId=...` 显式取消。重启后加载时处理未完成记录。
- **主画布**。左侧栏合并显示对话与独立搜索。桌面主工作区与可调宽的 [`GlobalRightPanel`](../src/routes/-components/global-right-panel.tsx) 并排，紧屏时自动收起左栏。开关助手保留当前人员上下文，候选人详情可分栏或聚焦显示。

### 2. 三层能力格

唯一事实源位于 [`src/kernel/modules.ts`](../src/kernel/modules.ts) 与 [`src/kernel/auth.ts`](../src/kernel/auth.ts)：

```text
effectiveAbilities = deploymentAbilities(modules) ∩ accountAbilities(account) ∩ channelAbilities(auth)
```

- 管理员仅扩展账号层权限，永远越不过部署上限；个人访问令牌永不获得账号管理、任务、审计与词表复查能力。
- `ABILITY_OWNER: Record<Ability, ModuleId | "core">` 在编译期强制每项能力声明归属模块；工作台可写状态统一由 `canWriteWorkspace(abilities)` 派生。

### 3. PostgreSQL 行级隔离（RLS）与模块门控视图

```mermaid
flowchart LR
    Read["所有业务读取"] --> Snap["withReadSnapshot / withCorpusSnapshot"]
    Snap --> Guc["事务内写入 talent.scope 与 talent.modules<br/>SET LOCAL ROLE talent_reader"]
    Guc --> Rls["基表 RLS 策略 + 模块门控视图"]
    Rls --> Zero["越权或未启用模块的数据返回 0 行"]

    Write["RPC / HTTP 写入与无 RLS 读取"] --> Gate["requireAbility / 404 拦截"] --> Assert["领域入口 assertModuleEnabled"]
```

- **`scope` 与 `modules` 正交**：后台任务与管理页即便使用 `scope = "all"`，仍受当前部署的 `talent.modules` 约束；仅审计回看历史事件人名时允许经专用 `withAuditSnapshot` 临时放开 `talent.modules = '*'`（AST 守卫锁定其全库仅 2 处出现）。
- **启动期视图防漂移**：PostgreSQL 视图按创建者权限执行，会绕过基表 RLS。[`src/platform/db/module-views.ts`](../src/platform/db/module-views.ts) 在首次读取与 `bun run doctor` 时通过 `pg_get_viewdef` 核验 `schema.ts` 声明的全部门控视图确含 `talent.modules`，缺失直接拒启并指向 [docs/DATABASE-UPGRADE.md](DATABASE-UPGRADE.md)。

### 4. 模型 SQL AST 沙箱与语料写者锁

- **AST 沙箱（[`src/platform/db/sandbox.ts`](../src/platform/db/sandbox.ts)）**：查询理解模型编写的 `where` 仅允许访问 `catalog` 视图，经 `libpg-query` AST 白名单校验后，在只读角色 `talent_query` 下以绑定参数执行；禁止探测非等值 `person_id`，检索执行路径不调用模型。
- **语料写者锁与锁外调模型（[`src/platform/db/corpus-session.ts`](../src/platform/db/corpus-session.ts)）**：全部语料写入经会话级 PostgreSQL advisory lock 串行化，收尾异常的独占连接直接销毁不回池。**任何数据库事务与写者锁持有期间严禁发起 LLM / Embedding 请求**。

---

## 六、单代码多形态部署装配

预置形态（`search` / `sourcing` / `workbench`）与环境变量配置见 [README.md](../README.md#部署形态)。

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

- **领域切分**：在职员工入职前的外部工作经历属于 `core`（`experience.kind = 'external'`）；`pool` 隔离的是非在职外部候选人档案（`profile_source.visibility is not null`）、PDF 原件、联系流水、跟进人与历史面评。
- **启动期不变量与同结构切换**：装配在启动期解析校验、运行中不变；所有形态共用同一套表结构，关闭模块后存量数据保留在库内但对读写路径完全不可见。历史搜索链若包含已停用模块条件，返回结构化 `disabledConditions` 并支持一键移除重搜。
- **全链路收敛**：受控路由通过 `staticData: { module }` + `moduleGuard` 返回 404；前端按 `useDeployment()` 与账号能力裁剪界面，并配合 `useOpenedOnce` 懒加载 `GlobalRightPanel` 与 `TokenDialog`（未启用 `copilot` 时搜索页无缝回退为独立搜索对话）；[`src/surfaces/jobs.ts`](../src/surfaces/jobs.ts) 在关闭 `pool` 时主动取消 `resume-import` 排班；[`src/agents/search/understand.ts`](../src/agents/search/understand.ts) 通过 `cacheByModules` 按启用模块缓存确定性系统提示词，保持模型前缀缓存命中。
- **进程内多形态并发测试**：[`src/platform/runtime/deployment.ts`](../src/platform/runtime/deployment.ts) 通过 `AsyncLocalStorage` 提供 `withDeployment`，支持单进程并发测试不同部署形态。

---

## 七、可执行架构守卫矩阵

上述全部架构约束均纳入 `bun run verify`，不靠人工约定维持：

| 守卫范围 | 验证入口 |
| --- | --- |
| 结论汇总与必须/排除对偶、单人核验的分块与并发合并、跨账号缓存隔离、流与刷新同形、视口触发与筛选一致 | [verification](../tests/verification.test.ts)、[concurrent](../tests/concurrent.test.ts)、[assess](../tests/assess.test.ts)、[search-verify](../tests/search-verify.test.ts)、[viewport-verify](../tests/viewport-verify.test.tsx)、[execute](../tests/execute.test.ts) |
| 五层 0 例外向下依赖（含类型）、`corpus`↔`search` 绝缘、生成式调用仅限 `agents/`、`kernel/` 纯净、`withAuditSnapshot` 仅限两处、`surfaces/` 禁碰 `platform/db/`、`routes/api/` 仅转交 `surfaces/`、能力元数据与审计声明完备、删除类命令锁死 `ui` 且禁 `batch` 审计 | [`tests/architecture.test.ts`](../tests/architecture.test.ts) |
| 信任区路由与运行时（`ZoneOf`、`assertZone`、`runAgent` / `runStructured`）、信任区工具放行（`blind` 仅见 `discover_catalog`）、跨区 `ask_search` 即时事件与拒名、服务端持久化 SSE 续流与显式停止 | [`tests/ai-router.test.ts`](../tests/ai-router.test.ts)、[`tests/ai-runtime.test.ts`](../tests/ai-runtime.test.ts)、[`tests/capabilities.test.ts`](../tests/capabilities.test.ts)、[`tests/copilot-search.test.ts`](../tests/copilot-search.test.ts) |
| 纯净寻才与工作台双形态查询理解隐私边界（请求体不含姓名与工号） | [`tests/understand-privacy.test.ts`](../tests/understand-privacy.test.ts) |
| 模块装配、三层能力格、令牌上限、门控视图清单与顶层路由归属 | [`tests/modules.test.ts`](../tests/modules.test.ts) |
| PostgreSQL RLS 隔离、写入口与 404 拦截、缺失门控视图拒启、历史搜索链降级、MCP/助手载荷裁剪 | [`tests/modules-server.test.ts`](../tests/modules-server.test.ts) |
| 多形态 UI 收敛、三栏宽度预算、详情与助手共存、安全 Markdown 渲染与懒加载边界 | [`tests/modules-ui.test.tsx`](../tests/modules-ui.test.tsx)、[`tests/markdown.test.tsx`](../tests/markdown.test.tsx) |
| `bun run doctor` 跨平台部署体检（无数据库亦可校验装配） | [`tests/doctor.test.ts`](../tests/doctor.test.ts) |
