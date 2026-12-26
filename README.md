# talent-search · 人才搜索

面向 HR 与业务负责人的人才搜索与寻访协作工具，从内部 HRIS 任职记录和外部候选人简历中检索人才，并将每项匹配追溯到具体经历证据。

- 产品范围与业务口径：[docs/PROJECT.md](docs/PROJECT.md)
- 系统架构与六原语设计：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 研发红线与工程边界：[AGENTS.md](AGENTS.md)
- 存量库升级手册：[docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)

## 本地运行

前置依赖：**Bun 1.4+** 与 **PostgreSQL 17**（无需额外扩展）。完整环境变量见 [.env.example](.env.example)。

```bash
docker run -d --name talent-pg \
  -e POSTGRES_USER=talent -e POSTGRES_PASSWORD=talent -e POSTGRES_DB=talent \
  -p 55434:5432 postgres:17

cp .env.example .env.local
# 编辑 .env.local：配置数据库、按需配置模型端点，并用 `openssl rand -base64 32` 生成 BETTER_AUTH_SECRET
bun install
bun run pii:install      # 启用站内助手时，先安装 uv，再以服务账号执行一次
bun run db:migrate
bun run doctor           # 按当前部署形态核对配置、迁移状态、数据库与模型端点
bun run auth:user create --username admin --name 管理员 --role admin --org 示例科技
bun run sync
bun run dev
```

开发服务监听 `http://localhost:3100`，默认读取 `src/capabilities/corpus/sources/sample/` 合成样例；启动后后台任务自动推进经历解析与词表整理。生产环境运行 `bun run build && bun run start`，配置仅取进程环境变量（不读 `.env*`），监听 `HOST` / `PORT`（默认 `0.0.0.0:3100`）。

**容器部署**：[compose.yaml](compose.yaml) 编排应用与 PostgreSQL 17，配置读取同目录 `.env`（另设 `POSTGRES_PASSWORD`）：

```bash
docker compose build app
docker compose run --rm app bun --no-env-file scripts/migrate.ts
docker compose up -d
```

**零 DDL 运行时**：`bun run db:migrate` 执行 `migrations/` 中的版本化 SQL 迁移并初始化只读角色 `talent_reader` 与 `talent_query`（由 DBA 预建角色时加 `--no-roles`）；线上应用启动后全程只读校验，不执行任何 DDL。

### 演示环境

`bun run demo` 按需创建 `talent_demo`、自动迁移、灌入合成数据并在 `http://127.0.0.1:3101` 启动；`bun run demo:reset` 重置库内数据（保留磁盘 PDF 原件与缓存）。可用参数切换形态对比（`--modules` 以 `-` 开头时写成 `--modules=-mcp`）：

```bash
bun run demo --edition search                  # 纯净寻才
bun run demo --edition sourcing --modules=+mcp # 内部寻访 + 个人工作台 MCP
bun run demo --edition workbench --instance 演示部门
```

首次运行生成权限 `0600` 的 `.env.demo`。四个演示账号统一密码 `DemoPass2026!`：

| 用户名 | 权限与数据范围 |
| --- | --- |
| `admin` | 示例科技全组织、全部外部资料、管理页 |
| `hrbp_recruiter` | 技术中心与增长中心；外部人才库可维护（可见全公司与技术中心资料） |
| `biz_lead` | 技术中心；外部人才库只读（可见全公司与技术中心资料） |
| `coe_analyst` | 示例科技全组织、仅内部员工 |

## 部署形态

同一份代码与数据库结构通过启动期环境变量装配（机制见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#六单代码多形态部署装配)）：

| `TALENT_EDITION` | 名称 | 启用的可选模块 | 适用场景 |
| --- | --- | --- | --- |
| `search` | 纯净寻才 | 无 | 仅内部人才搜索与档案查看（含员工入职前外部经历） |
| `sourcing` | 内部寻访 | `sourcing` | 内部调配与寻访清单协作 |
| `workbench`（默认） | 寻访工作台 | `sourcing`、`pool`、`copilot`、`mcp` | 内外一体寻访、外部人才库经营、AI 助手与个人 MCP |

- `TALENT_MODULES` 支持在形态上增减（如 `-mcp` / `+mcp`）或直接列出模块（`none` 表示仅内核）；`copilot` 须与 `sourcing` 或 `pool` 至少开启其一；`TALENT_INSTANCE_NAME`（≤30 字）显示于页面标题与登录页。
- 纯净寻才最小配置只需：`DATABASE_URL`、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL`、`LLM_BASE_URL`、`LLM_MODEL` 与 `TALENT_EDITION=search`（无需 `RESUME_*`、`COPILOT_*` 与 `TALENT_FILES_DIR`）。

## 账号管理

系统不开放注册、无默认账号，账号只停用不删除（停用或降权同步释放名下外部候选人跟进归属）。授权由组织范围（`>` 分级部门路径，含 `>` 需加引号）与外部人才库权限（`none` / `read` / `operate`）决定；管理员在 `/accounts` 管理其他账号，首个管理员与服务端运维通过 `auth:user` 完成：

```bash
bun run auth:user list
bun run auth:user create --username admin --name 管理员 --role admin --org 示例科技
bun run auth:user create --username hr_user --name 招聘同事 --org "示例科技>出行事业部" --pool-access operate
bun run auth:user set-scope --username hr_user --org "示例科技>出行事业部" --org "示例科技>增长中心"
bun run auth:user set-pool-access --username hr_user --pool-access read
bun run auth:user set-role --username hr_user --role admin
bun run auth:user reset-password --username hr_user
bun run auth:user disable --username hr_user
bun run auth:user enable --username hr_user
```

公网部署须启用 HTTPS（`BETTER_AUTH_URL` 与浏览器 Origin 一致），并在网关层对登录与 AI 搜索配置限流。

## 数据同步、解析与库维护

后台任务（`derive` / `review` / `resume-import`）与在线写入无锁解耦，状态与日志在 `/tasks` 查看。HRIS 接入须实现 [`src/capabilities/corpus/contract.ts`](src/capabilities/corpus/contract.ts)，默认支持 CSV 目录（`TALENT_SOURCE=csv-dir` + `TALENT_CSV_DIR`，格式见 [`csv-dir.ts`](src/capabilities/corpus/sources/csv-dir.ts)）或外部私有模块绝对路径（运行时加载、不进构建）。

```bash
bun run sync                                 # 锁外读取构建，短事务发布完整 HRIS 快照与公司知识
bun run sync --people-only                   # 仅同步人员、经历、职级与按期记录
bun run sync --knowledge-only                # 仅同步公司知识与岗位序列目录
bun run derive --retry-failed --limit 100    # 重试失败段
bun run derive --refresh-extract --limit 100 # 刷新旧版本抽取结果
bun run derive --refresh-align --limit 100   # 刷新旧版本对齐结果
```

新部署运行 `bun run db:migrate`；从早期 `db:push` 存量库升级时先停写备份，依次执行 `bun run db:migrate --baseline` 与 `bun run db:upgrade-specs`，详见 [docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)。PDF 原件按 SHA-256 存于 `TALENT_FILES_DIR`（默认 `.talent-files/`），多实例须共享持久卷并与数据库一并备份。

## 接口速查

### 站内 AI 助手（`copilot`）

- **能力与边界**：支持在右栏（`⌘J`）或首页主输入框一次交代多人的联系与寻访安排，重名时可手动选人，支持回看完整原话、点选联系方式、分批确认、跨轮续办与发起 AI 搜索/追问。助手与单人联系草稿均在应用服务器先经本地识别器（AstrLink Guard 0.1.3 INT8，CPU 离线推理）和规则遮蔽后再发往模型；识别不可用时停止发送，仍可手工登记。识别存在漏报/误报可能，**生产环境仍须配置独立合规的 `COPILOT_*` 端点**。
- **安装与镜像**：非容器部署需先装 `uv` 并以服务账号执行 `bun run pii:install`（自定义目录通过绝对路径 `TALENT_PII_DIR` 指定，须保留 `scripts/pii/`）；默认 Docker 镜像已内置识别器（`compose.yaml` 显式锁定 `TALENT_PII_DIR=/opt/talent-search/pii`），无需助手的部署可用 `docker build --target app` 跳过下载。
- **流式协议**：基于数据库租约 `run` / `run_event`，无需粘性路由；会话仅归属当前标签页。`POST /api/copilot`（上限 512 KiB）建会话并流式推送，`GET /api/copilot?sessionId=...&afterSeq=...` 断线续流，`DELETE /api/copilot?sessionId=...` 显式取消。

### 搜索编译与经历核验

召回口径、核验代数与排序规则见 [docs/PROJECT.md](docs/PROJECT.md) 与 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。条件无法执行或范围太宽均显式报错，不返回 0 人。

- **流式搜索编译**：`GET /api/search/compile?turnId=...&afterSeq=...` 推送编译步骤，`DELETE /api/search/compile?turnId=...` 中止。

#### 经历核验

`POST /api/search/verify` 需同源登录会话，JSON 上限 32 KiB，必填 `turnId`、`mode`，可选 `filters`；参数错误返回 400，条件无法执行返回 422，端点未配置返回 503。

| `mode` | 范围 |
| --- | --- |
| `frontier` | 队首 150 人中尚未读完的人 |
| `more` | 每次选至多 150 个未完成的人；续查时附 `after`（上次 `cursor`）与 `queueHash`，顺序变化或队尾已空时折返从头选取 |

SSE 仅推送进度：`progress` 按人数报告 `done / total / confirmed / excluded / failed`（首条附 `window { cursor, queueHash }`，`rosterChanged: true` 提示重取名单），末条 `done` 汇总 `verified / cached / failed`。断开后已保存结论保留，重发请求可续读。

### 个人工作台 MCP（`mcp`）

账号签发个人令牌（`仅查看` / `查看与维护`，库内只存 SHA-256，单账号最多 10 个有效令牌，停用账号自动撤销），连接 `/api/mcp/workspace`（上限 128 KiB）：

```bash
claude mcp add --transport http talent-search https://<站点>/api/mcp/workspace --header "Authorization: Bearer $TALENT_TOKEN"
codex mcp add talent-search --url https://<站点>/api/mcp/workspace --bearer-token-env-var TALENT_TOKEN
```

工具按账号能力、模块与令牌范围动态投射：只读包含 `find_people`、`get_person_profile`、`search_talent`、`discover_catalog`、`list_recent_searches`、`get_search_turn` 及按权限开放的 `ask_search` / 清单 / 外部人才库查询；写工具仅对可写令牌注册 `preview_operations` 与 `commit_operations`（不含删除与管理操作）。

### 外部语料解析与词表整理

设置 `DERIVE_MODE=external` + `DERIVE_TOKEN` 或 `REVIEW_JUDGE=external` + `REVIEW_TOKEN`（两令牌须不同）后启用以下接口，均需 `Authorization: Bearer <TOKEN>`（抗时序校验、Origin 校验、`Cache-Control: no-store`、超限 413）：

| 协议与端点 | 作用 | 上限 |
| --- | --- | --- |
| `MCP /api/mcp/derive` | `derive_list`、`derive_submit` | 512 KiB |
| `MCP /api/mcp/review` | `review_list`、`review_submit` | 64 KiB |
| `GET/POST /api/derive` | 外部脚本领题与提交抽取/对齐批次（支持 `part`/`parts` 分片） | 512 KiB |
| `GET/POST /api/review` | 外部脚本领词与提交词表归类判定（重复提交返回 409） | 64 KiB |

反向代理须保留对外 `Host` 并透传 SSE；前置可信代理时设 `TRUST_PROXY=true` 才采信 `X-Forwarded-For`。

## 核心配置

完整环境变量清单、默认值、思考开关写法与温度前缀说明均以 **[.env.example](.env.example)** 为唯一事实源；以下仅列最小必填与分区指引：

| 分区 | 关键变量 | 说明 |
| --- | --- | --- |
| 基础与认证（必填） | `DATABASE_URL`、`BETTER_AUTH_SECRET`、`BETTER_AUTH_URL` | PostgreSQL 17 连接串、≥32 字符随机密钥与固定 Origin |
| 形态装配 | `TALENT_EDITION`、`TALENT_MODULES`、`TALENT_INSTANCE_NAME` | 默认 `workbench`，按需增减模块与实例名 |
| `blind` 区（搜索与语料） | `LLM_*`、`EXTRACT_*`、`ALIGN_*`、`REVIEW_*` | 查询编译/核验共用 `LLM_*`；抽取/对齐/整理按需覆盖 |
| `workspace` 区（助手） | `COPILOT_*`、`TALENT_PII_DIR` | 助手与联系草稿端点及本地识别器目录；生产勿借用 `LLM_*` |
| `offline-pii` 区（简历） | `RESUME_*`、`TALENT_FILES_DIR` | 离线视觉解析与原件目录（仅 `pool`，绝不回退其他端点） |
| 数据源与外部队列 | `TALENT_SOURCE`、`DERIVE_*`、`REVIEW_JUDGE` | HRIS 适配器与外部解析/整理令牌 |

## 常用命令

```bash
bun run dev               # 开发服务器（localhost:3100）
bun run start             # 生产入口（先 bun run build；配置取进程环境变量）
bun run doctor            # 按部署形态体检配置、迁移状态、数据库与端点
bun run doctor --probe-ai # 按配置和协议分组实测模型端点（含思考开关与流式核验）
bun run demo              # 演示环境（127.0.0.1:3101）
bun run db:migrate        # 应用版本化 SQL 迁移并同步只读角色（旧库首次加 --baseline）
bun run db:upgrade-specs  # 将历史搜索条件升级为规范化条件树（0007 迁移后按需执行）
bun run sync              # 同步 HRIS 数据源与公司知识
bun run derive            # 手动执行一轮经历解析
bun run query "算法,+后端" # 命令行检索
bun run ui                # 设计系统预览与令牌调试工具
bun run icons             # 重新生成 public/ 图标与应用清单
bun run verify            # Biome 检查 + TypeScript 类型检查 + 测试（含条件执行的 PII Python 测试）+ 生产构建
```

模型策略验收（`eval:*` 调用实际配置的模型端点，真实用例仅留本机；**`eval`、`eval:understand`、`eval:match corpus` 会直连 `.env.local` 数据库——其中 `eval:understand` 会写入临时验收账号与搜索轮次——请勿将 `.env.local` 指向生产库**）：

```bash
bun run eval               # 检索基础验收
bun run eval:extract       # 经历抽取验收
bun run eval:review        # 词表整理验收
bun run eval:understand    # 查询理解验收
bun run eval:match run     # 合成经历匹配度盲评（真实语料 `corpus <用例.json>`，计分 `score <批次目录>`）
```

## 目录结构

`src/` 严格分五层单向依赖并守卫浏览器/服务端边界（详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```text
migrations/            版本化 SQL 迁移文件（生产、演示与测试三处同源）
src/kernel/            纯契约与纯代数：条件树与中文说明、核验代数、能力格、信任区、脱敏、DomainError
src/platform/          数据库（迁移、只读校验、RLS、Predicate SQL、Conclusion、Run）、AI 运行时、鉴权、审计、队列、存储
src/capabilities/      领域能力与 Capability Kernel（catalog / executor 事务预检与原子提交）
src/agents/            生成式智能体：搜索编译与核验、语料求解器、PDF 视觉解析、整理助手与联系草稿
src/surfaces/          薄入口层：RPC（rpc/）、MCP（mcp/）、HTTP/SSE（http/）、后台任务（jobs.ts）
src/routes/            TanStack Start 页面路由（只引 kernel 与 rpc）与极简 API 转发壳（api/）
src/components/        跨页产品组件与语义化 UI 基础组件（ui/）
scripts/               CLI、迁移与条件升级工具、演示环境、验收脚本与设计系统（design-system/）
evals/                 合成验收样例
tests/                 单元、AST 架构守卫、迁移与升级、RLS、锁序、PII worker、组件与 Postgres 集成测试
```
