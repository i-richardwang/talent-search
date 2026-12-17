# 系统架构与模块装配

`talent-search` 使用同一份代码、同一套 PostgreSQL Schema 与同一个构建产物，通过部署期配置支撑不同部门的能力组合（如仅内部人才搜索、内部寻访协作或完整工作台）。预置形态与环境变量配置见 [README.md](../README.md#部署形态)。

---

## 一、核心分层与模块边界

```mermaid
flowchart LR
    core["core · 搜索内核（必选）"]
    sourcing["sourcing · 寻访协作"]
    pool["pool · 外部人才库与跟进"]
    copilot["copilot · 站内整理助手"]
    mcp["mcp · 个人工作台 MCP"]

    core --> sourcing
    core --> pool
    core --> mcp
    sourcing -. "至少启用其一" .-> copilot
    pool -. "至少启用其一" .-> copilot
```

- **搜索内核（`core`）**：HRIS 同步、经历抽取与岗位序列对齐、技能词典整理、AI/关键词双模式搜索、不可变搜索链、个人履历与教育、人员总库 `/data`、技能词典 `/terms`、组织范围 RLS、账号 `/accounts`、任务 `/tasks` 与审计 `/audit`。
- **业务模块（`sourcing`、`pool`）**：`sourcing` 负责寻访清单与列表/看板协作；`pool` 负责外部候选人简历解析、招聘批次导入、资料可见范围、联系记录、跟进人与历史面评。
- **扩展通道（`copilot`、`mcp`）**：`copilot` 依赖 `sourcing` 或 `pool` 至少开启其一，仅提议已启用模块中的操作；`mcp` 随 `core` 可独立开启，当账号不具备任何可写业务能力时仅允许签发「仅查看」令牌。

**三条领域边界**：

1. **在职员工入职前外部经历属于 `core`，非在职外部档案属于 `pool`**：HRIS 同步的员工过往工作经历（`experience.kind = 'external'`，含公司知识、行业、集团、名企圈、技能抽取与词典）始终可用；`pool` 隔离的是 `profile_source.visibility is not null` 的外部候选人档案、PDF 原件、联系流水、跟进人与历史面评。
2. **模块装配是部署期不变量**：通过 `TALENT_EDITION` / `TALENT_MODULES` / `TALENT_INSTANCE_NAME` 在启动期解析并校验，不提供运行期热切换，避免在途任务、打开中的路由与搜索链处于半一致状态。
3. **同结构切换与账号权限口径**：全部形态共享同一套数据库结构，开启或关闭模块无需迁移表结构；降级后既有外部档案、清单、账号上的 `external_pool_access` 与历史搜索链原样保留在库内但对读写路径不可见。需要注意：在 `pool` 关闭期间新建的普通账号默认 `external_pool_access = 'none'`，后续开启 `pool` 后须由管理员按需授权；原先已持有 `read` / `operate` 的账号在重新开启后沿用原档位。

---

## 二、四项架构机制

### 1. 三层能力格与编译期归属

唯一事实源位于 [`src/kernel/modules.ts`](../src/kernel/modules.ts) 与 [`src/kernel/auth.ts`](../src/kernel/auth.ts)，有效能力按三层交集计算：

```text
effectiveAbilities = deploymentAbilities(modules) ∩ accountAbilities(account) ∩ channelAbilities(auth)
```

- **部署上限不可突破**：管理员（`admin`）仅扩展账号层权限，永远越不过 `deploymentAbilities(modules)`。
- **编译期穷尽归属**：`ABILITY_OWNER: Record<Ability, ModuleId | "core">` 强制每项能力声明归属模块；新增能力漏填归属时 TypeScript 编译报错。
- **单一可写口径**：工作台可写能力统一由 `canWriteWorkspace(abilities)`（是否持有 `list:write` 或 `pool:operate`）派生，同步驱动 `copilot:use`、`Actor.canWrite`、个人访问令牌签发、令牌弹窗选项与 MCP 写工具注册。

### 2. 数据库读取门控与写入口校验

```mermaid
flowchart TB
    req["页面 / AI / 后台读取"] --> snap["withReadSnapshot / withCorpusSnapshot"]
    snap --> guc["事务内设置 talent.scope 与 talent.modules<br/>SET LOCAL ROLE talent_reader"]
    guc --> rls["基表 RLS 策略 + 模块门控视图"]
    rls --> out["未启用模块的数据返回 0 行"]

    rpc["RPC 入口<br/>requireAbility(...)"] --> svc["领域服务入口<br/>assertModuleEnabled(...)"]
    http["HTTP 接口<br/>/api/mcp/workspace、/api/resumes/*<br/>模块关闭直接返回 404"] --> svc
```

- **`scope` 与 `modules` 正交**：即使后台任务或管理页传入 `scope = "all"`，快照事务仍携带当前部署的 `talent.modules`；仅审计日志回看历史记录人名时通过专用 `withAuditSnapshot` 放开 `talent.modules = '*'`。
- **视图门控校验**：PostgreSQL 视图按创建者权限执行、绕过基表 RLS。[`src/platform/db/module-views.ts`](../src/platform/db/module-views.ts) 直接从 `src/platform/db/schema.ts` 的 `MODULE_GATED_PUBLIC_VIEWS` 与 `MODULE_GATED_CATALOG_VIEWS` 视图对象读取名称，由首次读取校验（`assertModuleViewsCurrent`）与 `bun run doctor` 共用，通过 `pg_get_viewdef` 核验全部门控视图包含 `talent.modules`；若缺失则直接报错并指向 [docs/DATABASE-UPGRADE.md](DATABASE-UPGRADE.md)。
- **写入口并行守卫**：因 RLS 只守 `SELECT` 而写入以表属主身份执行，RPC 经 `requireAbility(...)` 校验、原始 HTTP 接口在模块关闭时直接返回 `404`，两者进入的领域写服务与无 RLS 读接口入口均再执行 `assertModuleEnabled(...)`；`deniedReason()` 区分“模块未开放”与“账号权限不足”。

### 3. AI 检索与工作台 Agent 边界收敛

- **目录与维度显式传参**：[`src/platform/db/catalog.ts`](../src/platform/db/catalog.ts) 与 [`src/kernel/dimensions.ts`](../src/kernel/dimensions.ts) 为外部视图、列与筛选维度标注 `module: "pool"`。所有纯函数要求显式传入 `modules: ModuleSet`，避免调用方漏传时静默回退到全量模块。
- **按模块缓存提示词**：[`src/agents/search/understand.ts`](../src/agents/search/understand.ts) 通过 `cacheByModules` 按启用模块集合缓存系统提示词（同一部署字节级确定，保持模型前缀缓存命中）。关闭 `pool` 时移除外部视图与联系/面评规则，并声明当前库仅包含在职员工档案与履历。
- **历史搜索链降级处理**：关闭模块后回看包含停用模块条件的 `search_turn`，检索执行在 `ConditionProblem.disabledModule` 标明受限模块并返回结构化 `disabledConditions` 空态，页面提供「去掉这几项再找」生成新轮次，不触发 500。
- **能力只声明一次**：[`src/capabilities/`](../src/capabilities/) 里每项只读能力与写命令各声明一次所属模块、所需能力、可投射入口（界面 / 整理助手 / 个人 MCP）、数据等级与审计方式；[`executor.ts`](../src/capabilities/executor.ts) 统一执行门禁、按账号裁剪入参结构、写声明式审计，并按账号与部署裁剪出助手与 MCP 看到的工具和操作结构（关闭模块的命令连结构都不出现）。删除清单、删除联系记录、删除外部资料在类型上只能落在界面通道，逐条确认后执行。界面上的清单动作直接提交同一套命令结构（[`sourcingCommand`](../src/kernel/workspace-ops.ts)），入口与领域写服务之间不再转换说法；档案页读取同样是登记在目录里的界面专用只读能力（`people.detail`），与助手、MCP 共用门禁与声明式审计。只投射到界面的能力不带工具名与进度说法。每项能力的数据等级按信任区声明：调模型的入口把自己所在的区域交给执行器（整理助手为 `workspace`），`queriesFor` 只投射该区能承接的工具，`executeQuery` 遇到超出区域的能力抛 `TrustZoneViolation`（判定见 `src/kernel/trust-zones.ts` 的 `zoneAllows`）；只回人数统计的 `discover_catalog` 属于 `blind` 区。「按需求搜人」（`ask_search`）要调起搜索智能体，由 [`src/agents/workspace/queries.ts`](../src/agents/workspace/queries.ts) 在智能体层与领域查询拼成工作台的完整只读能力；它只把那一句需求交给查询理解，对话、页面信息与人名不跨信任区。

### 4. 页面装配、按需加载与后台队列

- **公共装配加载**：[`src/routes/__root.tsx`](../src/routes/__root.tsx) 在 `beforeLoad` 并行拉取公共 `loadDeployment()`（客户端首次加载后复用）与 `currentUser()`，未登录的 `/login` 与 404 页均可正确渲染实例名与页面标题。
- **路由与界面收敛**：受控页面路由通过 `staticData: { module }` 声明归属并用 `moduleGuard` / `assertRouteModule` 在模块关闭时抛出 `notFound()`；搜索页 URL 筛选参数通过 `activeView(search, modules)` 剔除未启用模块的筛选键；界面组件均基于 `useDeployment()` 与账号能力裁剪列、菜单与文案，不按形态名写条件分支。
- **按需代码分割**：[`AppShell`](../src/routes/-components/app-shell.tsx) 与 [`AccountMenu`](../src/routes/-components/account-menu.tsx) 配合 `useOpenedOnce` 懒加载 `CopilotDrawer` 与 `TokenDialog`，关闭对应模块时首屏不引入其代码。
- **后台队列与运行态展示**：[`src/surfaces/jobs.ts`](../src/surfaces/jobs.ts) 仅在 `pool` 启用时注册 `resume-import` 与原件回收定时任务，模块关闭时主动取消既有排班；启动日志（`bootDeployment`）与管理员 `/tasks` 顶部的「系统装配」卡展示当前形态、模块、队列与模型端点状态。

---

## 三、依赖方向与代码组织

`src/` 分五层，每层只引用自己和更下层，没有任何例外（类型引用也算）；路由与组件是最外层的界面壳，可以引用任何一层。

```mermaid
flowchart BT
    kernel["kernel · 纯类型与纯函数"]
    platform["platform · 数据库、模型运行时、鉴权、审计、队列、存储"]
    capabilities["capabilities · 领域能力与执行器"]
    agents["agents · 调模型的智能体"]
    surfaces["surfaces · RPC、MCP、HTTP、后台任务"]
    app["routes / components · 界面壳"]

    platform --> kernel
    capabilities --> platform
    agents --> capabilities
    surfaces --> agents
    app --> surfaces
```

| 层 | 放什么 | 不许做什么 |
| --- | --- | --- |
| `src/kernel/` | 模块清单与形态解析（`modules.ts`）、三层能力格（`auth.ts`）、信任区（`trust-zones.ts`）、筛选维度、日期、工作台操作结构、简历结构（`resume.ts`）与搜索契约（`search/`：条件、查询、搜索规格、理解说明与搜索过程）等前后端共用的纯代码；数据库 JSON 列的类型标注只从这里取 | 引用 `server-only`、数据库驱动、Node 内置模块或模型 SDK |
| `src/platform/` | `db/`：唯一 Schema、RLS 快照、权限谓词、模型 SQL 沙箱、语料写者锁；`ai/`：模型端点、信任区路由与运行时；`auth/`、`audit/`、`jobs/queue.ts`（只有队列原语）、`storage/`、`http/`、`runtime/deployment.ts`（进程装配与 `assertModuleEnabled`） | 引用领域能力（连 `import type` 也不行）；`schema.ts` 不得引入 `server-only`（drizzle-kit 以 CJS 加载） |
| `src/capabilities/` | `search/`、`corpus/`（含数据源契约、管线与进程内待办队列）、`ingestion/`（简历资料发布与身份比对，HRIS 同步与人才库共用）、`people/`、`sourcing/`、`pool/`、`admin/`；`registry.ts` / `catalog.ts` / `executor.ts` 声明并执行全部读写能力 | 发起生成式模型调用（需要时由智能体层以回调注入，如经历解析的 `CorpusSolver`、简历的 `ResumeParser`）；`corpus/` 与 `search/` 互相引用 |
| `src/agents/` | `search/`（查询理解、判定、评分与搜索链执行，`blind` 区）、`corpus/`（经历解析与词表整理的内置处理器，`blind` 区：领一批题、单步结构化作答、交卷，按回执定向重答一次，不跑多步工具循环）、`ingestion/resume-parser.ts`（`offline-pii` 区）、`workspace/`（整理助手与联系纪要草稿，`workspace` 区） | 被能力层或平台层引用 |
| `src/surfaces/` | `rpc/*-functions.ts`（`createServerFn`）、`mcp/`（工作台与语料 MCP 及其 HTTP 外壳）、`http/`（整理助手 SSE、外部解析与复核接口）、`jobs.ts`（把能力与智能体注册进后台队列） | 承载业务规则：入口只做鉴权、解析与投射 |

其余约束：

- 搜索与语料两个能力域严格互不 import，只通过 `src/platform/db/schema.ts` 共享结构。
- 生成式模型调用只经 `src/platform/ai/runtime.ts`，且只有 `src/agents/` 引用它；模型档位按信任区路由，跨区只能显式传递脱敏后的输入。
- 读取全部模块的 `withAuditSnapshot` 只在 `src/platform/db/snapshot.ts` 定义、只由 `src/platform/audit/audit.ts` 使用。
- `scripts/doctor.ts` 是跨平台部署体检（可无 `DATABASE_URL` 校验配置与装配）。

---

## 四、自动化守卫与验证

[`src/platform/runtime/deployment.ts`](../src/platform/runtime/deployment.ts) 在生产环境按进程环境变量解析一次装配，同时通过 `AsyncLocalStorage` 提供 `withDeployment(config, fn)`，供测试套件与演示灌数在同一进程内并发隔离验证多种形态。

以下约束全部纳入 `bun run verify` 持续检查：

| 守卫范围 | 测试位置 |
| --- | --- |
| 五层只向下依赖（含类型引用、无例外）、搜索与语料互不引用、核心层纯净、生成式调用只在智能体层、`withAuditSnapshot` 仅限快照与审计回看、每项能力声明模块/数据等级/入口、入口层按通道分目录 | [`tests/architecture.test.ts`](../tests/architecture.test.ts) |
| 配置解析、增减语法、依赖校验、三层能力格、令牌上限 | [`tests/modules.test.ts`](../tests/modules.test.ts) |
| 全部目录/门控视图显式归属且确含 `talent.modules`；全部顶层路由显式归属与抽屉/弹窗懒加载 | [`tests/modules.test.ts`](../tests/modules.test.ts) |
| PostgreSQL RLS 隔离、写入口与 404 拦截、只读账号不可签发可写令牌、缺失门控视图拒启、历史搜索链兼容、MCP/整理助手工具与载荷裁剪 | [`tests/modules-server.test.ts`](../tests/modules-server.test.ts) |
| 多形态 UI 收敛（导航、搜索选框、URL 筛选收敛、`/data`、档案、`/accounts`、`/audit`、`/login`、`/candidates`、`/follow-ups`、令牌弹窗、装配卡）与受控路由 `staticData` / 404 守卫 | [`tests/modules-ui.test.tsx`](../tests/modules-ui.test.tsx) |
| 纯净寻才与工作台双形态查询理解隐私边界（请求体不含姓名与工号） | [`tests/understand-privacy.test.ts`](../tests/understand-privacy.test.ts) |
| `bun run doctor` 按形态核对数据库版本、模块视图、角色、模型端点与目录 | [`tests/doctor.test.ts`](../tests/doctor.test.ts) |
