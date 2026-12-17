# talent-search 开发红线

运行方式与配置见 [README.md](README.md)，产品范围见 [docs/PROJECT.md](docs/PROJECT.md)。
本文件只保留代码本身无法表达的硬禁令、跨模块不变量与底层暗坑；实现细节以代码、类型与测试为准。

## 安全、隐私与测试隔离

- **严禁真实数据入库**：真实员工/候选人资料、PDF 原件、联系方式、导出结果、查询快照及私有适配器的表名/字典码不得进入仓库代码、文档或夹具；测试与仓库样例仅使用合成数据。
- **测试完全隔离**：运行测试前必须将 `TALENT_SOURCE` 固定为合成样例，使用临时 schema（`search_path` 仅含当前用例 schema）与进程内假模型，严禁触碰 `.env.local` 中的真实数据源。
- **模型数据边界**：
  - 查询理解、经历判定与匹配评分请求禁止包含姓名和工号（由 `tests/understand-privacy.test.ts` 守卫）。
  - 含姓名、联系方式与页面图像的 PDF 简历仅发送给独立配置的离线视觉端点（`RESUME_*`）；联系方式在写入经历与说法前必须剥离。
  - 站内整理助手（`COPILOT_*`）与联系纪要草稿（`TOUCH_*`）会发送当前用户可见的姓名、联系纪要与清单信息，默认可复用 `LLM_*` 便于本地调试，生产环境须指向合规可信端点。
  - 模型密钥只通过环境变量注入，不写进代码或数据库。

## 数据库、Schema 与并发锁

- **Schema 唯一来源**：`public` 表/视图与 `catalog` 视图统一定义在 `src/platform/db/schema.ts`，由 `bun run db:push` 同步，不生成迁移文件。
- **`db:push` 两大暗坑**：
  - 修改 `CHECK` 约束表达式时**必须同步改约束名**（Drizzle 不比较同名约束的表达式）。
  - 修改视图列或查询时，须先手动 `DROP VIEW` 再执行 `bun run db:push`。
- **语料写者锁与锁外调模型**：所有语料写入（同步、简历发布、外部资料删除、招聘批次、解析、词表整理、跟进人转交）均须经 `src/platform/db/corpus-session.ts` 的会话级 advisory lock 串行化；收尾失败的独占连接直接销毁，禁止放回连接池。**禁止在数据库事务内或持有语料写者锁期间发起 LLM / Embedding 调用或写缓存**。
- **解析版本独立生效**：抽取与对齐各用显式语义版本，按批在正式表内事务更新。换模型或润色提示词只更新新结果的元数据。岗位序列目录变化只重跑对齐，禁止改写抽取短语。外部在途任务按当前提示词、回答结构与语义版本校验。
- **严格校验日期**：日期倒置、缺开始日或生效日/外部经历日期在未来的记录必须报错拒绝，禁止猜测或钳制。

## 权限、RLS、沙箱与审计

- **认证与会话**：Better Auth 仅负责认证与会话，屏蔽插件自带管理端点；账号写事务与审计保留在 `src/capabilities/admin/accounts.ts`。
- **功能权限**：统一由 `src/kernel/auth.ts` 派生能力，RPC 通过 `src/surfaces/rpc/auth-functions.ts` 声明所需能力；禁止散落角色判断或借用其他功能的权限字段。
- **数据可见性**：由 PostgreSQL RLS 强制执行；SQL 权限谓词统一定义在 `src/platform/db/access.ts`。
- **行级数据隔离（RLS）**：请求读取人员数据必须经 `withCorpusSnapshot` / `withReadSnapshot` 显式声明 `Scope` 并切至 `talent_reader`（应用首次读取前按 `schema.ts` 安装 RLS 策略条件）；`all` 范围仅限 CLI、验收、后台任务与全局管理页。管理员身份不扩大个人检索范围；共享寻访清单不授予额外人员资料权限；`search_turn` 严格归属发起人私有（管理员亦不可跨账号查看）。
- **外部资料可见范围**：外部资料、待确认导入与面试记录各自携带 `visibility`/`org_path`（HRIS 资料两者皆空）；身份与教育行只随同一范围内仍可见的资料暴露，面试记录还须本人档案可见；同一范围只以最新一版生效，删除或补传后按剩余最新版重算。写入「仅指定组织可见」须校验该组织在操作者数据范围内。
- **模型 SQL 沙箱**：模型编写的 `where` 仅能访问 `catalog` 视图，须经 `src/platform/db/sandbox.ts`（`libpg-query` AST 白名单）校验并在只读角色 `talent_query` 下执行；检索执行路径禁止调用模型。
- **审计只追加**：`audit_event` 只追加不修改；详情查看、原件访问与外部解析取数须先成功写审计再返回（审计失败则请求失败），详情链接关闭预取。任何新增对外返回个人数据的入口均须纳入审计。
- **服务端鉴权**：所有 RPC 经 `src/surfaces/rpc/auth-functions.ts` 中间件校验，当前账号只从 `context.viewer` 读取；账号只停用不删除。

## 可选模块与部署形态

- **唯一事实源**：可选产品能力只有 `src/kernel/modules.ts` 中的 `sourcing` / `pool` / `copilot` / `mcp`，由 `TALENT_EDITION` / `TALENT_MODULES` 在启动时解析、运行中不变；新增可选能力先登记模块与依赖，禁止另设环境开关。
- **三层能力格**：有效能力 = 部署上限 ∩ 账号能力 ∩ 通道档位（`src/kernel/auth.ts` 的 `ABILITY_OWNER`、`abilitiesOf`、`tokenAbilitiesOf`），管理员也不越过部署上限；新增能力须在 `ABILITY_OWNER` 标明归属模块。
- **数据库门控**：`src/platform/db/schema.ts` 中新增属于 `pool` 或 `sourcing` 的表、视图或 RLS 策略，读取条件必须带 `moduleEnabledSql(...)`（`POOL_ON` / `SOURCING_ON`）；RLS 只守读取，对应写服务与无 RLS 接口必须先 `assertModuleEnabled(...)`。
- **全模块读取**：`talent.modules = '*'` 只允许由 `withAuditSnapshot` 传入（审计回看已停用模块里的人名），其他入口一律按当前部署读取。
- **界面与路由收敛**：模块关闭后页面、导航、提示词、MCP 工具与后台队列不留对应入口；受控路由声明 `staticData: { module }` 并用 `moduleGuard` / `assertRouteModule` 抛出 `notFound()`，界面按 `useDeployment()` 的模块与账号能力判断，不按形态名分支。

## 模块边界与前端红线

- **五层只向下依赖**（由 `tests/architecture.test.ts` 守卫）：
  - `src/kernel/`（纯类型与纯函数）← `src/platform/`（数据库、模型运行时、鉴权、审计、队列、存储、运行态部署装配）← `src/capabilities/`（领域能力）← `src/agents/`（调模型的智能体）← `src/surfaces/`（RPC、MCP、HTTP 与后台任务注册）← 路由与组件。没有例外，连 `import type` 也不能向上：`schema.ts` 为 JSON 列标注的简历、搜索条件、理解说明与搜索过程类型都放在 `src/kernel/`（`resume.ts`、`search/`）。
  - `src/kernel/` 不得依赖服务端、数据库、Node 内置模块与模型 SDK；生成式模型调用只放在 `src/agents/`，能力层需要时由智能体层以回调注入（能力层只读端点配置与调用嵌入）；模型档位按 `src/kernel/trust-zones.ts` 的信任区经 `src/platform/ai/router.ts` 路由，跨区只能显式传递脱敏后的输入；调模型的入口取只读工具与执行时都要带上自己所在的区域（`queriesFor` / `executeQuery` 的 `zone`），只拿得到数据等级不高于该区的能力。
  - `src/capabilities/corpus/` 与 `src/capabilities/search/` 互不 import，通过 `src/platform/db/schema.ts` 共享结构；HRIS 适配器与管线仅通过 `src/capabilities/corpus/contract.ts` 交互，私有适配器运行时加载、不进 Vite 构建。
  - 触及数据库连接或密钥的模块必须声明 `import "@tanstack/react-start/server-only"`（`src/platform/db/schema.ts` 供 drizzle-kit CJS 加载，除外）。
  - 路由内 `-` 前缀文件/目录为路由私有，禁止跨路由导入；产品代码禁止导入 `scripts/design-system/`。
- **业务用语与 UI 边界**：面向 HR 的界面与模型说明禁止出现 `src/kernel/internal-words.ts` 中的内部术语，不暴露模型内部工作状态；复用 `src/components/ui/` 与 `src/styles.css` 语义令牌，不引入第二套组件库、裸色值或魔法 z-index。
- **代码自解释**：优先用命名、类型与结构自解释，不写复述代码或记录修改历史的注释；仅在存在非显而易见的“为什么”（锁序、底层限制、安全边界）时写简洁标准的工程中文。

## 验证

```bash
bun run verify  # Biome 检查 + TypeScript 类型检查 + 测试 + 生产构建
bun run doctor  # 按当前部署形态核对配置、数据库与模型端点
```

改动提示词或判定策略时，另行运行对应的 `eval` / `eval:extract` / `eval:review` / `eval:understand` / `eval:match` 验收脚本。
