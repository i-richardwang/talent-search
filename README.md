# talent-search · 人才搜索

面向 HR 与业务负责人的人才搜索与寻访协作工具，从内部 HRIS 任职记录和外部候选人简历中检索人才，并将每项匹配追溯到具体经历证据。

- 产品范围与领域模型：[docs/PROJECT.md](docs/PROJECT.md)
- 系统架构与安全原语：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 研发红线与底层暗坑：[AGENTS.md](AGENTS.md)
- 存量库升级手册：[docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)

## 本地运行

前置依赖：**Bun 1.4+** 与 **PostgreSQL 17**（无需额外扩展）。完整环境变量说明见 [.env.example](.env.example)。

```bash
docker run -d --name talent-pg \
  -e POSTGRES_USER=talent -e POSTGRES_PASSWORD=talent -e POSTGRES_DB=talent \
  -p 55434:5432 postgres:17

cp .env.example .env.local
# 编辑 .env.local：配置数据库、按需配置模型端点，并用 `openssl rand -base64 32` 生成 BETTER_AUTH_SECRET
bun install
bun run db:push
bun run doctor           # 按当前部署形态核对配置、数据库、门控视图与模型端点
bun run auth:user create --username admin --name 管理员 --role admin --org 示例科技
bun run sync
bun run dev
```

开发服务默认监听 `http://localhost:3100`，默认读取 `src/capabilities/corpus/sources/sample/` 下的合成样例；启动后后台任务自动推进经历解析与词表整理。生产构建后运行 `bun run build && bun run preview`。

**数据库角色**：应用用户以表属主身份建表与写入；页面和 AI 读取均切至 `talent_reader`（受 RLS 约束），模型 `where` 在只读角色 `talent_query` 下执行。应用的数据库用户需具备建角色权限，或预先创建并授权这两个角色。

### 演示环境

`bun run demo` 按需创建 `talent_demo` 数据库、灌入合成员工与外部候选人并在 `http://127.0.0.1:3101` 启动演示服务；`bun run demo:reset` 重置库内数据（保留磁盘上的 PDF 原件与缓存）。同一份演示库可在启动时切换任意形态对比：

```bash
bun run demo --edition search                  # 纯净寻才
bun run demo --edition sourcing --modules=+mcp # 内部寻访 + 个人工作台 MCP
bun run demo --edition workbench --instance 演示部门
```

`--modules` 以 `-` 开头时写成 `--modules=-mcp`。首次运行会生成权限为 `0600` 的 `.env.demo`（复用 `.env.local` 的数据库主机与模型配置，并生成独立 `BETTER_AUTH_SECRET`；库名须含 `demo` / `sample` / `test` 且不含查询参数）。PDF 渲染优先调用本机 Chrome/Edge/Chromium（可用 `CHROME_PATH` 指定）。

四个演示账号统一密码 `DemoPass2026!`：

| 用户名 | 权限与数据范围 |
| --- | --- |
| `admin` | 示例科技全组织、全部外部资料、管理页 |
| `hrbp_recruiter` | 技术中心与增长中心；外部人才库可维护（可见全公司与技术中心资料） |
| `biz_lead` | 技术中心；外部人才库只读（可见全公司与技术中心资料） |
| `coe_analyst` | 示例科技全组织、仅内部员工 |

## 部署形态

同一份代码与数据库结构通过启动期环境变量装配，运行中不变（机制与边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#六单代码多形态部署装配)）：

| `TALENT_EDITION` | 名称 | 启用的可选模块 | 适用场景 |
| --- | --- | --- | --- |
| `search` | 纯净寻才 | 无 | 仅内部人才搜索与档案查看（含员工入职前外部经历） |
| `sourcing` | 内部寻访 | `sourcing` | 内部调配与寻访清单协作 |
| `workbench`（默认） | 寻访工作台 | `sourcing`、`pool`、`copilot`、`mcp` | 内外一体寻访、外部人才库经营、AI 助手与个人 MCP |

- **可选模块**：`sourcing`（寻访清单）、`pool`（外部人才库、PDF 解析、联系纪要、跟进人与历史面评）、`copilot`（站内 AI 助手，须至少开启 `sourcing` 或 `pool` 其一）、`mcp`（个人访问令牌与工作台 MCP）。
- **增减与实例名**：`TALENT_MODULES` 支持在形态上增减（如 `TALENT_MODULES=-mcp` / `+mcp`）或直接列出模块（`none` 表示仅内核）；`TALENT_INSTANCE_NAME`（≤30 字）显示于页面标题与登录页。
- **纯净寻才最小配置示例**（无需 `RESUME_*`、`TOUCH_*`、`COPILOT_*` 与 `TALENT_FILES_DIR`）：

```dotenv
TALENT_EDITION=search
TALENT_INSTANCE_NAME=示例部门
DATABASE_URL=postgresql://talent:talent@127.0.0.1:5432/talent
BETTER_AUTH_SECRET=<至少 32 字符随机密钥>
BETTER_AUTH_URL=http://localhost:3100
LLM_BASE_URL=https://llm.example/v1
LLM_MODEL=<查询理解模型>
```

## 账号管理

系统不开放注册、无默认账号，账号仅停用不删除。授权由**组织范围**（`>` 分级部门路径）与**外部人才库权限**（`none` / `read` / `operate`）共同决定；管理员可在 `/accounts` 管理其他账号，首个管理员及服务端运维通过 `auth:user` 完成（含 `>` 路径需加引号）：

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

公网部署须启用 HTTPS（`BETTER_AUTH_URL` 与浏览器访问 Origin 一致），并在网关层对登录与 AI 搜索配置限流。

## 数据同步、解析与库维护

三类后台任务（`sync` / `derive` / `review`）互斥运行，状态与日志在 `/tasks` 查看：

- **接入 HRIS**：实现 [`src/capabilities/corpus/contract.ts`](src/capabilities/corpus/contract.ts)。默认支持 CSV 目录（`TALENT_SOURCE=csv-dir` + `TALENT_CSV_DIR`，格式见 [`csv-dir.ts`](src/capabilities/corpus/sources/csv-dir.ts)）或外部私有模块路径（`TALENT_SOURCE=/abs/path/adapter.ts`，运行时加载、不进构建）。
- **同步与定向刷新**：

```bash
bun run sync                                 # 单事务发布完整 HRIS 快照
bun run sync --people-only                   # 仅同步人员、经历、职级与按期记录
bun run sync --knowledge-only                # 仅同步公司知识与岗位序列目录
bun run derive --retry-failed --limit 100    # 重试失败段
bun run derive --refresh-extract --limit 100 # 刷新旧提示词哈希的抽取结果
bun run derive --refresh-align --limit 100   # 刷新旧提示词哈希的对齐结果
```

- **更新表结构**：修改 [`src/platform/db/schema.ts`](src/platform/db/schema.ts) 后，须停写并全量备份 Postgres → 如改动视图则先手动 `DROP VIEW` → 执行 `bun run db:push` 逐项核对差异（禁止盲用 `--force`）→ 启动应用自动重装 RLS 策略。存量库升级 SQL 见 [docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)。PDF 原件按 SHA-256 存于 `TALENT_FILES_DIR`（默认 `.talent-files/`），多实例须共享持久卷并与数据库一并备份。

## MCP、站内助手与外部接口

### 站内 AI 助手（`copilot`）

在任意页面点右上角助手开关或按 `⌘J` / `Ctrl+J` 展开非模态右栏（桌面端与候选人详情同屏共存且保持至少 `420px` 主画布宽度，窄屏自动切换非破坏性抽屉），也可在首页主框或 `⌘K` 快捷菜单直接交代需求。助手经 `POST /api/copilot`（同源会话、SSE 流式、上限 512 KiB）启动由服务端托管的持久化回合，刷新或切换标签页时经 `GET /api/copilot?sessionId=...` 自动重放并续流，停止按钮经 `DELETE /api/copilot?sessionId=...` 显式中止；多实例部署须保证同一会话的流式请求粘性路由到同一进程。对话历史与提议确认回执持久化在本人私有的 `copilot_session` / `copilot_message` 并与左侧最近记录统一呈现；搜人请求经脱敏桥调用 `ask_search` 立即切入 `/s/$turnId` 活画布，写操作经 `propose_operations` 输出待确认清单，最终由用户在界面确认后落库。

### 按需核验经历

搜索条件一经写入即可读取完整的字面命中名单。`POST /api/search/verify` 接受同源登录会话和不超过 32 KiB 的 JSON `{ turnId, personIds, filters? }`，每次 1–25 个编号，重复编号只处理一次；`filters` 是名单当前的筛选，省略即不筛选。只处理本人搜索中、当前筛选下确实在名单上的可见人员，其余编号不作答。SSE 先发缓存结果，再按核验完成顺序逐人发 `person`（含人员结论 `result` 与逐段结论 `segments`），最后发 `done`。其中 `verified`、`cached` 和 `failed` 分别统计新核验、无需调用和失败的人数。请求断开即取消，无需粘性会话。网页按滚动位置核验进入视野附近的人，打开详情的人优先；浏览器不支持时自动核验前 15 人。点击「核验其余 N 人」可继续核验已加载的人员，每次最多 25 人。切换筛选会停止旧的核验。名单与详情原地更新，点击状态标记可查看每条条件的摘录与理由。核验筛选只改变当前显示的行。助手在画布可用后默认核验前 15 人，最多再补验一轮新排到前面的人，合计不超过 30 秒，再读取更新后的排序。

### 个人工作台 MCP（`mcp`）

账号在「访问令牌」中签发个人令牌（`仅查看` 或 `查看与维护`，库内只存 SHA-256，单账号最多 10 个有效令牌；停用账号自动撤销），连接 `/api/mcp/workspace`（上限 128 KiB）：

```bash
claude mcp add --transport http talent-search https://<站点>/api/mcp/workspace --header "Authorization: Bearer $TALENT_TOKEN"
codex mcp add talent-search --url https://<站点>/api/mcp/workspace --bearer-token-env-var TALENT_TOKEN
```

工具按账号能力、部署模块与令牌范围动态投射：只读包含 `find_people`、`get_person_profile`、`search_talent`、`discover_catalog`、`list_recent_searches`、`get_search_turn`，配置查询理解时提供 `ask_search`（支持 `notifications/progress` 与取消），以及按权限开放的清单与外部人才库查询；写工具仅对可写令牌注册 `preview_operations` 与 `commit_operations`（不含不可逆删除与管理操作）。

### 外部语料解析与词表整理

支持内置模型模式与外部服务模式（共用队列、格式与语义版本校验）。设置 `DERIVE_MODE=external` + `DERIVE_TOKEN` 或 `REVIEW_JUDGE=external` + `REVIEW_TOKEN`（两令牌须不同）后启用以下接口，均需 `Authorization: Bearer <TOKEN>`：

| 协议与端点 | 作用 | 上限 |
| --- | --- | --- |
| `MCP /api/mcp/derive` | `derive_list`、`derive_submit` | 512 KiB |
| `MCP /api/mcp/review` | `review_list`、`review_submit` | 64 KiB |
| `GET/POST /api/derive` | 外部脚本领题与提交抽取/对齐批次（支持 `part`/`parts` 分片） | 512 KiB |
| `GET/POST /api/review` | 外部脚本领词与提交词表归类判定（重复提交返回 409） | 64 KiB |

反向代理须保留对外 `Host` 并透传 SSE 流。

## 核心配置

模型信任区与数据边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#五四维纵深安全与并发不变量)，常用变量如下：

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 是 | PostgreSQL 17 连接串 |
| `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` | 是 | 会话密钥（≥32 字符）与固定访问 Origin |
| `TALENT_EDITION` / `TALENT_MODULES` / `TALENT_INSTANCE_NAME` | 否 | 部署形态（默认 `workbench`）、模块增减与实例名 |
| `LLM_BASE_URL` / `LLM_MODEL` | 否 | `blind` 区：查询编译和按需核验共用此配置。|
| `LLM_ASSESS_TIMEOUT_MS` | 否 | 核验单次请求默认 25000 毫秒。单人总时限为单次时限的两倍 |
| `LLM_VERIFY_CONCURRENCY` / `LLM_ASSESS_CONCURRENCY` | 否 | 每批默认并发 8 人，每个进程默认同时执行最多 16 个核验请求 |
| `EXTRACT_BASE_URL` / `EXTRACT_MODEL` | 否 | `blind` 区：经历抽取（需 `tool_choice=required`）；对齐与整理默认复用 |
| `ALIGN_BASE_URL` / `ALIGN_MODEL` / `REVIEW_MODEL` | 否 | `blind` 区：序列对齐与词表整理独立端点/模型覆盖 |
| `EMBED_BASE_URL` / `EMBED_MODEL` / `EMBED_SPACE_ID` | 否 | `blind` 区：词表近邻检索嵌入（更换模型或归一化须换 `EMBED_SPACE_ID`） |
| `COPILOT_BASE_URL` / `COPILOT_MODEL` / `TOUCH_BASE_URL` / `TOUCH_MODEL` | 否 | `workspace` 区：整理助手与联系草稿（未配时回退 `LLM_*`，生产须配独立合规端点） |
| `RESUME_BASE_URL` / `RESUME_MODEL` / `TALENT_FILES_DIR` | 否 | `offline-pii` 区：离线视觉 PDF 解析与原件目录（仅 `pool`，绝不回退其他端点） |
| `DERIVE_MODE` / `DERIVE_TOKEN` / `REVIEW_JUDGE` / `REVIEW_TOKEN` | 否 | 外部解析/整理开关与独立鉴权令牌 |
| `TALENT_SOURCE` / `TALENT_CSV_DIR` | 否 | HRIS 数据源适配器（默认合成样例） |

## 常用命令

```bash
bun run dev              # 开发服务器（localhost:3100）
bun run doctor           # 按部署形态体检配置、数据库与端点
bun run demo             # 演示环境（127.0.0.1:3101）
bun run db:push          # 同步 Schema 至数据库
bun run sync             # 同步 HRIS 数据源
bun run derive           # 手动执行一轮经历解析
bun run query "算法,+后端" # 命令行检索
bun run ui               # 设计系统预览与令牌调试工具
bun run icons            # 重新生成 public/ 图标与应用清单
bun run verify           # Biome 检查 + TypeScript 类型检查 + 测试 + 生产构建
```

模型策略验收（`eval:*` 调用实际配置的模型端点，真实用例仅留本机）：

```bash
bun run eval               # 检索基础验收
bun run eval:extract       # 经历抽取验收
bun run eval:review        # 词表整理验收
bun run eval:understand    # 查询理解验收
bun run eval:match run     # 合成经历匹配度盲评（真实语料 `corpus <用例.json>`，计分 `score <批次目录>`）
```

## 目录结构

`src/` 严格分五层向下依赖（由 `tests/architecture.test.ts` 静态守卫，详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```text
src/kernel/            纯类型与纯函数：模块、能力格、信任区、操作契约、简历与搜索模型
src/platform/          数据库（Schema、RLS、SQL 沙箱、语料写者锁）、AI 运行时与路由、鉴权、审计、队列、存储
src/capabilities/      领域能力与 Capability Kernel（registry / catalog / executor）
src/agents/            生成式智能体：搜索编译器、语料处理器、简历视觉解析、整理助手与联系草稿
src/surfaces/          薄入口层：按领域拆分的 RPC（rpc/）、MCP（mcp/）、HTTP/SSE（http/）、后台任务（jobs.ts）
src/routes/            TanStack Start 页面路由与极简 API 转发壳（api/）
src/components/        跨页产品组件与语义化 UI 基础组件（ui/）
scripts/               CLI、演示环境、验收脚本与设计系统（design-system/）
evals/                 合成验收样例
tests/                 单元测试、架构 AST 守卫、组件测试与 Postgres 集成测试
```
