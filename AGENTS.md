# talent-search 开发红线

运行与配置见 [README.md](README.md)，产品范围见 [docs/PROJECT.md](docs/PROJECT.md)，完整架构设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
本文件只保留不可违反的硬禁令、跨模块不变量与底层暗坑；实现细节以代码、类型与测试为准。

## 安全、隐私与测试隔离

- **严禁真实数据入库**：真实员工/候选人资料、PDF 原件、联系方式、查询快照及私有适配器的表名/字典码不得进入仓库代码、文档或夹具；测试与样例仅用合成数据。
- **测试完全隔离**：运行测试前必须将 `TALENT_SOURCE` 固定为合成样例，使用临时 schema（`search_path` 仅含当前用例 schema）与进程内假模型，严禁触碰 `.env.local` 中的真实数据源。
- **三级信任区边界**：
  - `blind`（查询理解、经历判定、匹配评分、经历解析、词表整理与嵌入）禁止发送姓名、工号与联系方式（`tests/understand-privacy.test.ts` 守卫）；跨区 `ask_search` 须经 `withheld` 主动拒绝含可见人名的需求。
  - `offline-pii`（PDF 简历解析）仅发往独立配置的 `RESUME_*` 离线视觉端点，禁止回退任何其他档；联系方式写入经历前必须剥离。
  - `workspace`（`COPILOT_*` / `TOUCH_*`）会发送当前账号可见的姓名、联系纪要与清单，本地可回退 `LLM_*`，生产须指向独立合规端点。
  - 模型密钥仅经环境变量注入，禁止写入代码或数据库。

## 数据库、Schema 与并发锁

- **Schema 唯一来源**：`public` 表/视图与 `catalog` 视图统一定义在 `src/platform/db/schema.ts`，由 `bun run db:push` 同步，不生成迁移文件；该文件供 `drizzle-kit` CJS 加载，**禁止引入 `@tanstack/react-start/server-only`**。
- **`db:push` 两大暗坑**：
  - 修改 `CHECK` 约束表达式时**必须同步改约束名**（Drizzle 不比较同名约束的表达式）。
  - 修改视图列或查询时，须先手动 `DROP VIEW` 再执行 `bun run db:push`。
- **语料写者锁与锁外调模型**：全部语料写入（同步、简历发布、外部资料删除、招聘批次、解析、词表整理、跟进人转交）须经 `src/platform/db/corpus-session.ts` 的会话级 advisory lock 串行化；收尾失败的独占连接直接销毁、禁止回池。**严禁在数据库事务内或持有语料写者锁期间发起 LLM / Embedding 调用或写缓存**。
- **解析版本独立生效**：抽取与对齐各自按语义版本分批事务生效；润色提示词或换模型只更新新结果元数据；岗位序列变更只重跑对齐、禁止改写抽取短语；外部在途任务按当前提示词、回答结构与语义版本校验。
- **严格校验日期**：日期倒置、缺开始日或生效日/外部经历日期在未来的记录必须报错拒绝，禁止猜测或钳制。

## 权限、RLS、沙箱与审计

- **认证与账号**：Better Auth 仅负责认证与会话，屏蔽插件管理端点；账号写事务与审计保留在 `src/capabilities/admin/accounts.ts`，账号只停用不删除。
- **三层能力格**：有效能力 = 部署上限 ∩ 账号能力 ∩ 通道档位（`src/kernel/auth.ts` 的 `ABILITY_OWNER`、`abilitiesOf`、`tokenAbilitiesOf`），管理员亦不越过部署上限；新增能力须在 `ABILITY_OWNER` 声明归属模块。所有 RPC 经 `src/surfaces/rpc/auth-functions.ts` 中间件校验，当前账号只取 `context.viewer`。
- **行级隔离（RLS）与模块门控**：人员读取必须经 `withReadSnapshot` / `withCorpusSnapshot` 显式声明 `Scope` 并切至 `talent_reader`（SQL 谓词统一定义在 `src/platform/db/access.ts`）；`all` 范围仅限 CLI、验收、后台任务与全局管理页。`pool` / `sourcing` / `copilot` 的新增表、视图与 RLS 策略必须带 `moduleEnabledSql(...)`，对应写服务与无 RLS 读接口须先 `assertModuleEnabled(...)`。管理员不扩大检索范围；共享清单不授额外人员权限；`search_turn` 与 `copilot_session` / `copilot_message` 严格归发起人私有。`withAuditSnapshot`（`talent.modules = '*'`）全库仅限 `snapshot.ts` 与 `audit.ts` 两处。
- **外部资料可见范围**：外部资料、待确认导入与面试记录各自携带 `visibility` / `org_path`（HRIS 两者皆空）；身份与教育行随同范围可见资料暴露，面试记录还须本人档案可见；同范围以最新版生效，删补后按剩余最新版重算；写入「仅指定组织可见」须校验该组织在操作者数据范围内。
- **模型 SQL 沙箱**：模型编写的 `where` 仅能访问 `catalog` 视图，须经 `src/platform/db/sandbox.ts`（`libpg-query` AST 白名单）校验并在 `talent_query` 下执行；检索执行路径禁止调用模型。
- **审计只追加与显式声明**：`audit_event` 只追加不修改；详情查看、原件访问与外部解析取数须先写审计再返回（审计失败则请求失败），详情链接关闭预取。Capability Kernel 中每项查询须声明 `audit`、每项命令须声明 `audit`（`batch` / `transactional` / `none`），删除与管理类命令类型上锁死 `channels: ["ui"]` 且禁止 `batch`。

## 分层边界与工程规范

- **零例外五层单向依赖**（由 `tests/architecture.test.ts` AST 守卫）：
  - `src/kernel/` ← `src/platform/` ← `src/capabilities/` ← `src/agents/` ← `src/surfaces/` ← `routes / components`（连 `import type` 都不允许反向）。
  - `src/kernel/` 保持纯净，不依赖 `server-only`、数据库、Node 内置模块或 AI SDK；触及数据库或密钥的其余服务端模块须声明 `import "@tanstack/react-start/server-only"`。
  - 生成式模型调用只经 `src/platform/ai/runtime.ts` 且只在 `src/agents/` 发起；模型驱动入口取/执行只读能力须传 `zone`。
  - `src/capabilities/corpus/` 与 `src/capabilities/search/` 互不 import；HRIS 适配器只经 `src/capabilities/corpus/contract.ts` 交互，私有适配器不进 Vite 构建。
  - `src/surfaces/` 禁止直接引用 `src/platform/db/`；`src/routes/api/` 只允许转发到 `src/surfaces/`（仅 `/api/auth/$.ts` 转发到 `src/platform/auth/auth.ts`）。
  - 路由内 `-` 前缀文件/目录为路由私有，禁止跨路由导入；产品代码禁止导入 `scripts/design-system/`。
- **可选模块唯一事实源**：只有 `src/kernel/modules.ts` 中的 `sourcing` / `pool` / `copilot` / `mcp`，禁止另设环境开关；受控路由声明 `staticData: { module }` 并配 `moduleGuard` / `assertRouteModule`，界面按 `useDeployment()` 与账号能力裁剪、不按形态名分支。
- **业务用语与 UI**：面向 HR 的界面与模型说明禁止出现 `src/kernel/internal-words.ts` 中的内部术语，不暴露模型内部状态；复用 `src/components/ui/` 与 `src/styles.css` 语义令牌，不引入第二套组件库、裸色值或魔法 z-index。
- **代码自解释、极简注释**：优先用命名、类型与结构自解释，不写复述代码或记录历史的注释；只在存在非显而易见的“为什么”（锁序、安全边界、底层限制）时写一句简洁的工程中文。

## 验证

```bash
bun run verify  # Biome 检查 + TypeScript 类型检查 + 测试 + 生产构建
bun run doctor  # 按当前部署形态核对配置、数据库与模型端点
```

改动提示词或判定策略时，另行运行对应的 `eval` / `eval:extract` / `eval:review` / `eval:understand` / `eval:match` 验收脚本。
