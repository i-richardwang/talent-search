# talent-search 开发红线

运行与配置见 [README.md](README.md)，产品范围见 [docs/PROJECT.md](docs/PROJECT.md)，完整六原语架构设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
本文件只保留不可违反的硬禁令、跨模块不变量与底层边界；实现细节以代码、类型与测试为准。

## 安全、隐私与测试隔离

- **严禁真实数据入库**：真实员工/候选人资料、PDF 原件、联系方式、查询快照及私有适配器的表名/字典码不得进入仓库代码、文档或夹具；测试与样例仅用合成数据。
- **测试完全隔离**：运行测试前必须将 `TALENT_SOURCE` 固定为合成样例，使用临时 schema（`search_path` 仅含当前用例 schema，经同一套 `migrations/` 建库）与进程内假模型，严禁触碰 `.env.local` 中的真实数据源。
- **三级信任区边界**：
  - `blind`（查询理解、经历核验、经历抽取、序列对齐、词表整理）：所有系统自有经历数据进入 `blind` 前必须经单一脱敏出口 `src/kernel/redaction.ts`（`blindRedactor`）按登记姓名、工号、编号与联系方式精确遮蔽（`tests/understand-privacy.test.ts` 与 `tests/external-derive.test.ts` 守卫）；禁止跨区借用端点。
  - `offline-pii`（PDF 视觉解析）：仅发往独立配置的 `RESUME_*` 离线视觉端点，禁止回退任何其他档；入库前经 `src/kernel/contact.ts` 精确剥离联系方式，禁止使用泛化正则误伤日期或业务指标。
  - `workspace`（`COPILOT_*`，含站内整理助手与联系纪要草稿）：会发送当前账号可见的姓名、清单与联系纪要，本地可回退 `LLM_*`，生产须指向独立合规端点；禁止再设独立 `TOUCH_*` 档位或绕过 `copilot` 模块门控。
  - 模型密钥仅经环境变量注入，禁止写入代码或数据库。

## 数据库、版本化迁移与无锁并发

- **版本化 SQL 迁移唯一来源**：数据库结构变更必须新增编号文件 `migrations/NNNN_*.sql` 并同步更新 `src/platform/db/schema.ts`，由 `bun run db:migrate` 执行（`tests/migrations.test.ts` 静态守卫零漂移）。**已执行的迁移文件禁止事后修改**；禁止回退到 `db:push`。
- **零 DDL Web 运行时**：在线 Web 进程只通过 `src/platform/db/ready.ts` 做只读核验，严禁在请求路径中执行 `CREATE ROLE`、`GRANT`、`ALTER POLICY` 或建临时表。`schema.ts` 禁止引入 `@tanstack/react-start/server-only`（供 `db:studio` 加载）。
- **来源独占事实与内容寻址结论**：
  - `person` 仅存身份锚点与全公司口径 `is_employee`；HRIS、PDF 与招聘批次均为 `profile_source`，所有事实行（雇佣、身份、教育、经历、面试）直挂唯一 `source_id` 并级联删除，禁止跨来源共享经历行。
  - 全部模型纯函数输出（`assess`、`extract`、`align`、`review`、`resume_parse`）统一存入 `conclusion(kind, fn_version, input_key)`，版本指纹由显式规约/提示词/目录摘要生成（禁止哈希 Zod 内部 JSON Schema 产物）。
  - **严禁引入全局语料写者锁**；在线写入使用 `src/platform/db/transaction.ts` 的 `withTransaction` 与行级锁，HRIS 同步的数据读取与构建必须在事务外完成；**严禁在数据库事务内发起 LLM 调用**。
- **严格校验日期与联系方式**：日期倒置、缺开始日或未来日期必须报错拒绝；仅格式合法的邮箱与 7–15 位手机号可写入 `person_identity` 哈希，禁止将空值占位符入身份键。

## 权限、RLS、条件树、运行与审计

- **认证与账号**：Better Auth 仅负责认证与会话，屏蔽插件管理端点；账号写事务（含停用/降权时释放名下 `person_owner`）与审计保留在 `src/capabilities/admin/accounts.ts`，账号只停用不删除。
- **纯净三层能力格**：有效能力 = 部署上限 ∩ 账号能力 ∩ 通道档位（`src/kernel/auth.ts`），禁止新增旁路权限布尔位（如旧 `canWrite`）；新增能力须在 `ABILITY_OWNER` 声明归属模块。所有 RPC 经 `src/surfaces/rpc/auth-functions.ts` 中间件单次鉴权与 `DomainError` 错误净化，禁止向前端暴露原始数据库异常。
- **行级隔离（RLS）与模块门控**：人员与私有记录读取必须经 `withReadSnapshot` / `withCorpusSnapshot` 显式声明 `Scope` 并切至 `talent_reader`；所有来源事实表的 RLS 均从单一视图 `visible_source` 派生。`search_turn`、`copilot_session`、`copilot_message`、`run`、`run_event` 均须启用 RLS。`pool` / `sourcing` / `copilot` 的新增表、视图与策略须带 `moduleEnabledSql(...)`，写入口先 `assertModuleEnabled(...)`。`withAuditSnapshot` 全库 AST 锁死仅限 `snapshot.ts` 与 `audit.ts` 两处。
- **规范化条件树**：搜索条件以 `src/kernel/search/predicate.ts` 的封闭 `Predicate` 为唯一持久化形态；模型编写的 SQL 须经 `sandbox.ts` 解析并下沉为 `Predicate`（不能无损投影中文说明的写法当场拒绝），执行经 `predicate-sql.ts` 在 `talent_query` 下参数化运行，检索执行路径禁止调用模型。
- **统一运行总线与事务内操作**：
  - 长耗时与流式任务统一使用 `src/platform/db/run.ts` 的租约 `run` + 只追加 `run_event`；读取路径严禁根据本地内存态修改数据库运行状态。
  - Capability Kernel 中每项写命令只有唯一事务内 `execute`：预检经 `withDryRun` + `SAVEPOINT` 回滚并返回摘要，提交在同事务内校验摘要、写业务、落审计并登记 `operation_commit` 幂等键；删除与管理类命令类型上锁死 `channels: ["ui"]`。
- **全渠道事务写审计与幂等查看审计**：`audit_event` 只追加不修改；全部渠道（`ui` / `copilot` / `mcp` / `system`）的写操作与业务变更同事务提交审计；单资源查看（人员详情、已发布及待审 PDF 原件）在返回前按 `(user_id, action, resource_type, resource_id, access_day)` 幂等落盘（审计失败则请求失败）；外部令牌返回非空名单前前置审计。

## 分层边界与工程规范

- **零例外五层单向依赖 + 浏览器边界**（由 `tests/architecture.test.ts` AST 守卫）：
  - `src/kernel/` ← `src/platform/` ← `src/capabilities/` ← `src/agents/` ← `src/surfaces/` ← `routes / components`（含 `import type` 零例外）。
  - **浏览器打包红线**：`src/routes/`（非 `api/`）与 `src/components/` 只允许引用 `src/kernel/` 与 `src/surfaces/rpc/`，连 `import type` 都不允许触碰 `platform/`、`capabilities/`、`agents/` 或非 RPC `surfaces/`。
  - `src/kernel/` 保持绝对纯净，不依赖 `server-only`、数据库、Node 内置模块、AI SDK 或任何层外模块；其余触及数据库或密钥的服务端模块须声明 `import "@tanstack/react-start/server-only"`。
  - 生成式模型调用只经 `src/platform/ai/runtime.ts` 且只在 `src/agents/` 发起；模型驱动入口取/执行只读能力须传 `zone`。
  - `src/capabilities/corpus/` 与 `src/capabilities/search/` 互不 import；`src/capabilities/corpus/` 禁止 import `src/capabilities/ingestion/`；HRIS 适配器只经 `src/capabilities/corpus/contract.ts` 交互，私有适配器不进 Vite 构建。
  - `src/surfaces/` 禁止引用 `src/platform/db/`；`src/surfaces/rpc/` 仅可引用 `capabilities/`、`agents/`、`kernel/` 与 `platform/auth/access.ts`；`src/routes/api/` 只允许转发到 `src/surfaces/`（认证路由转发至 `src/platform/auth/auth.ts`）。
  - 路由内 `-` 前缀文件/目录为路由私有，禁止跨路由导入；产品代码禁止导入 `scripts/design-system/`。
- **可选模块唯一事实源**：只有 `src/kernel/modules.ts` 中的 `sourcing` / `pool` / `copilot` / `mcp`，禁止另设环境开关；受控路由声明 `staticData: { module }` 并配 `moduleGuard` / `assertRouteModule`，界面按 `useDeployment()` 与账号能力裁剪、不按形态名分支。
- **业务用语与 UI**：面向 HR 的界面与模型说明禁止出现 `src/kernel/internal-words.ts` 中的内部术语；复用 `src/components/ui/`、`src/components/ui/app-layout.tsx` 单一分栏与 `src/styles.css` 语义令牌，不引入第二套组件库、裸色值或魔法 z-index。
- **代码自解释、极简注释**：优先用命名、类型与结构自解释，不写复述代码或记录历史的注释；只在存在非显而易见的“为什么”（锁序、安全边界、规划器/底层限制）时写一句简洁的工程中文。

## 验证

```bash
bun run verify  # Biome 检查 + TypeScript 类型检查 + 测试 + 生产构建
bun run doctor  # 按当前部署形态核对配置、迁移状态、数据库与模型端点
```

改动提示词或判定策略时，另行运行对应的 `eval` / `eval:extract` / `eval:review` / `eval:understand` / `eval:match` 验收脚本。
