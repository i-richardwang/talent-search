# talent-search · 人才搜索

面向 HR 与业务负责人的人才搜索与寻访协作工具，从内部 HRIS 任职记录和外部候选人简历中检索人才，并将每项匹配追溯到具体经历证据。

- 产品范围与领域模型：[docs/PROJECT.md](docs/PROJECT.md)
- 系统架构与六原语设计：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 研发红线与工程边界：[AGENTS.md](AGENTS.md)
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
bun run pii:install      # 启用站内助手时，先安装 uv，再以服务账号执行一次
bun run db:migrate
bun run doctor           # 按当前部署形态核对配置、迁移状态、数据库与模型端点
bun run auth:user create --username admin --name 管理员 --role admin --org 示例科技
bun run sync
bun run dev
```

开发服务默认监听 `http://localhost:3100`，默认读取 `src/capabilities/corpus/sources/sample/` 下的合成样例；启动后后台任务自动推进经历解析与词表整理。生产环境运行 `bun run build && bun run start`：Bun 生产入口托管静态产物并转发动态请求，配置只取进程环境变量（不读 `.env*` 文件），监听 `HOST` / `PORT`（默认 `0.0.0.0:3100`）。

**容器部署**：[compose.yaml](compose.yaml) 编排应用与 PostgreSQL 17，配置读取同目录 `.env`（参照 `.env.example`，另设 `POSTGRES_PASSWORD`）：

```bash
docker compose build app
docker compose run --rm app bun --no-env-file scripts/migrate.ts
docker compose up -d
```

**数据库角色与零 DDL 运行时**：`bun run db:migrate` 执行 `migrations/` 中的版本化 SQL 迁移并初始化只读角色 `talent_reader`（受 RLS 约束）与 `talent_query`（模型条件执行）。若由 DBA 预先建好角色并授权给应用账号，可加 `--no-roles` 参数运行迁移；**线上应用进程启动后全程只读校验，不执行任何 DDL，无需建角色权限**。

### 演示环境

`bun run demo` 按需创建 `talent_demo` 数据库、自动执行迁移、灌入合成员工与外部候选人并在 `http://127.0.0.1:3101` 启动演示服务；`bun run demo:reset` 重置库内数据（保留磁盘上的 PDF 原件与缓存）。同一份演示库可在启动时切换任意形态对比：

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

- **可选模块**：`sourcing`（寻访清单）、`pool`（外部人才库、PDF 解析、联系纪要、跟进人与历史面评）、`copilot`（站内 AI 助手与联系纪要草稿，须至少开启 `sourcing` 或 `pool` 其一）、`mcp`（个人访问令牌与工作台 MCP）。
- **增减与实例名**：`TALENT_MODULES` 支持在形态上增减（如 `TALENT_MODULES=-mcp` / `+mcp`）或直接列出模块（`none` 表示仅内核）；`TALENT_INSTANCE_NAME`（≤30 字）显示于页面标题与登录页。
- **纯净寻才最小配置示例**（无需 `RESUME_*`、`COPILOT_*` 与 `TALENT_FILES_DIR`）：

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

系统不开放注册、无默认账号，账号仅停用不删除（停用或降权同步释放名下外部候选人跟进归属）。授权由**组织范围**（`>` 分级部门路径）与**外部人才库权限**（`none` / `read` / `operate`）共同决定；管理员可在 `/accounts` 管理其他账号，首个管理员及服务端运维通过 `auth:user` 完成（命令行变更同样写入审计，含 `>` 路径需加引号）：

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

后台任务（`derive` / `review` / `resume-import`）与在线写入彻底无锁解耦，运行状态与日志在 `/tasks` 查看：

- **接入 HRIS**：实现 [`src/capabilities/corpus/contract.ts`](src/capabilities/corpus/contract.ts)。默认支持 CSV 目录（`TALENT_SOURCE=csv-dir` + `TALENT_CSV_DIR`，格式见 [`csv-dir.ts`](src/capabilities/corpus/sources/csv-dir.ts)）或外部私有模块路径（`TALENT_SOURCE=/abs/path/adapter.ts`，运行时加载、不进构建）。
- **同步与定向刷新**：

```bash
bun run sync                                 # 锁外读取构建，短事务发布完整 HRIS 快照与公司知识
bun run sync --people-only                   # 仅同步人员、经历、职级与按期记录
bun run sync --knowledge-only                # 仅同步公司知识与岗位序列目录（独立保留全部公司与别名）
bun run derive --retry-failed --limit 100    # 重试失败段
bun run derive --refresh-extract --limit 100 # 刷新旧版本抽取结果
bun run derive --refresh-align --limit 100   # 刷新旧版本对齐结果
```

- **数据库迁移与存量升级**：所有结构演进均通过 `migrations/NNNN_*.sql` 管理。新部署直接运行 `bun run db:migrate`；从早期 `db:push` 版本升级时先停写备份，依次执行 `bun run db:migrate --baseline`（自动核对并应用后续迁移）与 `bun run db:upgrade-specs`（将旧搜索条件升级为规范化条件树），详见 [docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)。PDF 原件按 SHA-256 存于 `TALENT_FILES_DIR`（默认 `.talent-files/`），多实例须共享持久卷并与数据库一并备份。

## MCP、站内助手与外部接口

### 站内 AI 助手（`copilot`）

可以一次粘贴多人的沟通记录。点回复中的姓名可查看档案，重名时也可以用工号、公司或岗位查找。选定的人保存在本人私有对话里，同一处提及派生的操作共用人选。登记前还可以改选，已经执行其中一项后人选固定。

可以一次交代「第一位先不定下次时间，第二位换成当前这位，第三条不用记了，再加一条昨天的联系」。手动保存的修改、选定的人和加入备注的联系方式都留在本人私有草稿里，勾选状态只在当前页面保留。移除待办不会删除已登记的记录。

可以先确认一部分，之后说「继续处理剩下的」。同一份待办会移到最新回复中，已完成项保留回执。另起一份待办不影响前一份。同一天同一个人有多次联系时会提醒，仍可以分别登记。

站内助手和单人联系草稿都会先在应用服务器本地识别个人信息。可以展开「查看完整原话」，结合上下文确认联系方式属于该人后再点选加入备注。助手不会自动回填号码、邮箱或微信。修改已有记录只提交变化，助手只能追加备注。完整修改或清空原备注请在人员档案中操作。

原话仍保存在本人私有会话中。识别可能漏报或误报，公司、职位和经历也可能间接识别个人，生产环境仍须配置独立合规端点。误判为人名的公司或岗位，可以在联系草稿和搜索条件里恢复。助手发起搜索时，模型只看到受保护词的引用，应用在本地代入原词。后续追问、重试和经历核验也会遮蔽这些词。未配置查询理解时，助手仍可按关键词查找。独立搜索框、离线 PDF 解析和个人 MCP 沿用各自的数据规则。

**本地识别器**使用 [AstrLink Guard](https://huggingface.co/QuantumNous/astrlink-guard) 0.1.3 INT8。安装时需要联网，`bun run pii:install` 使用 uv 准备独立 Python 环境并校验固定版本权重，运行时只用本地 CPU。若要自定义目录，在安装前导出绝对路径 `TALENT_PII_DIR`，服务进程需使用相同路径。非容器部署还须保留 `scripts/pii/`。默认 Docker 镜像包含识别器。无需助手的部署可以用 `docker build --target app -t talent-search .` 跳过识别器下载。这个镜像没有自带识别器，启用助手前应改回默认镜像或挂载完整运行环境。运行 `bun run doctor` 检查。识别器不可用时停止相关模型请求，仍可手工登记。

在首页以外的页面点右上角助手开关或按 `⌘J` / `Ctrl+J` 展开非模态右栏（桌面端与候选人详情同屏共存，窄屏切换抽屉），也可用 `⌘K` 快捷菜单直接交代需求。首页只有主输入框这一个入口：交代需求后对话在页面中间展开（地址为 `/?chat=<对话编号>`，刷新后仍在），搜出名单后页面换到 `/s/$turnId`、助手回到右栏接着同一条回复。助手运行基于统一的数据库租约与只追加事件表（`run` / `run_event`），经 `POST /api/copilot`（上限 512 KiB）原子建会话并流式推送，`GET /api/copilot?sessionId=...&afterSeq=...` 支持刷新、断线与跨实例续流，`DELETE /api/copilot?sessionId=...` 显式取消，**无需粘性路由**。助手会话严格归属当前标签页，不跨标签页干扰其他工作区。自然语言搜人调用 `ask_search` 切入 `/s/$turnId` 活画布，写操作经真事务回滚预检输出含前后对照的确认卡片，用户确认后与审计及幂等回执同一事务提交。

### 搜索编译与经历核验

- **召回只看这个人写了什么**：任职记录、岗位、技能及其同义词、简历原文、任职部门与公司名全部可搜，同步或入库后当场生效，模型还没解析完也搜得到；命中与库里人数、谁在看无关。条件写坏、超时或范围太宽都明确报出，不当成没有人（`search_talent` 报错，`get_search_turn` 与 `ask_search` 返回 `problem`，不带 `total` 与 `people`）。外部行业只按公司登记的主营行业限定，不从经历文字里猜。
- **流式搜索编译**：自然语言轮次经 `GET /api/search/compile?turnId=...&afterSeq=...` 实时推送探索步骤并支持 `DELETE /api/search/compile?turnId=...` 中止；编译完成后写入封闭条件树，关键词与自然语言在同一条搜索链上无缝衔接。

#### 经历核验

经历按判据合批，模型在同一请求内逐段返回。逐段校验通过即可保存，首位满足全部约束的人可立即入榜，后续刷新合并。修改评分规约、模型或思考开关会使既有结论失配，下次核验按需重算。

`POST /api/search/verify` 需要同源登录会话，JSON 请求体上限 32 KiB。必填 `turnId`、`mode`，可附 `filters`。未知字段或格式错误返回 400，条件无法执行返回 422，端点未配置返回 503。

| `mode` | 范围 |
| --- | --- |
| `frontier` | 队首 150 人中尚未读完的人 |
| `more` | 每次选至多 150 个未完成的人。续查时同时传 `after`（上次的 `cursor`）和 `queueHash`。未传、顺序变化或后面无人待核验时从头选取 |

SSE 只推送进度。`progress` 按人数报告 `done / total / confirmed / excluded / failed`，首条附 `window { cursor, queueHash }`。`rosterChanged: true` 提示重新读取名单，加分项尚未读完时 `done` 可以不变。最后一条 `done` 汇总 `verified / cached / failed`。断开后保留已保存的结论，重新请求可续读。

### 个人工作台 MCP（`mcp`）

账号在「访问令牌」中签发个人令牌（`仅查看` 或 `查看与维护`，库内只存 SHA-256，单账号最多 10 个有效令牌；停用账号自动撤销），连接 `/api/mcp/workspace`（上限 128 KiB）：

```bash
claude mcp add --transport http talent-search https://<站点>/api/mcp/workspace --header "Authorization: Bearer $TALENT_TOKEN"
codex mcp add talent-search --url https://<站点>/api/mcp/workspace --bearer-token-env-var TALENT_TOKEN
```

工具按账号能力、部署模块与令牌范围动态投射：只读包含 `find_people`、`get_person_profile`、`search_talent`、`discover_catalog`、`list_recent_searches`、`get_search_turn`，配置查询理解时提供 `ask_search`（支持 `notifications/progress` 与取消），以及按权限开放的清单与外部人才库查询；写工具仅对可写令牌注册 `preview_operations`（返回对照与摘要 `digest`）与 `commit_operations`（校验摘要后原子提交，不含不可逆删除与管理操作）。

### 外部语料解析与词表整理

支持内置单条并发求解与外部服务模式（直接对接统一 `conclusion` 表与立即校验）。设置 `DERIVE_MODE=external` + `DERIVE_TOKEN` 或 `REVIEW_JUDGE=external` + `REVIEW_TOKEN`（两令牌须不同）后启用以下接口，均需 `Authorization: Bearer <TOKEN>`（统一抗时序校验、Origin 校验、`Cache-Control: no-store` 与超限返回 413）：

| 协议与端点 | 作用 | 上限 |
| --- | --- | --- |
| `MCP /api/mcp/derive` | `derive_list`、`derive_submit` | 512 KiB |
| `MCP /api/mcp/review` | `review_list`、`review_submit` | 64 KiB |
| `GET/POST /api/derive` | 外部脚本领题与提交抽取/对齐批次（支持 `part`/`parts` 分片） | 512 KiB |
| `GET/POST /api/review` | 外部脚本领词与提交词表归类判定（重复提交返回 409） | 64 KiB |

反向代理须保留对外 `Host` 并透传 SSE 流；生产入口默认只认连接本身的来源地址，前置可信代理时设 `TRUST_PROXY=true` 才采信其 `X-Forwarded-For`。

## 核心配置

模型信任区与数据边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#五四维纵深安全与审计模型)，常用变量如下：

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` / `PG_POOL_MAX` | 是 / 否 | PostgreSQL 17 连接串与单进程连接池上限（默认 `20`） |
| `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` | 是 | 会话密钥（≥32 字符）与固定访问 Origin |
| `TALENT_EDITION` / `TALENT_MODULES` / `TALENT_INSTANCE_NAME` | 否 | 部署形态（默认 `workbench`）、模块增减与实例名 |
| `LLM_BASE_URL` / `LLM_MODEL` / `LLM_TEMPERATURE` | 否 | `blind` 区：查询编译和经历核验共用。核验要求兼容 `stream=true` 与 `response_format=json_schema`，推理模型可将温度设为 `default` |
| `*_ENABLE_THINKING` / `*_THINKING_PARAM` | 否 | 思考开关（不设则不发送）与它的写法：`reasoning_effort`（默认）、`chat_template_kwargs`、`flags`；前缀为 `LLM` / `EXTRACT` / `ALIGN` / `COPILOT` / `RESUME`。用 `bun run doctor --probe-ai` 核对端点是否真的照做 |
| `LLM_TIMEOUT_MS` / `LLM_UNDERSTAND_TIMEOUT_MS` / `LLM_ASSESS_TIMEOUT_MS` | 否 | 查询编译单次请求超时（默认 `60000` ms）、整次编译的兜底时限（默认 `300000` ms 与单次超时三倍取大）与单次核验超时（默认 `60000` ms，进并发闸门后计时） |
| `LLM_VERIFY_CONCURRENCY` / `LLM_ASSESS_CONCURRENCY` | 否 | 每次核验的并发请求数（默认 `4`）与整个进程的核验请求并发上限（默认 `8`） |
| `EXTRACT_BASE_URL` / `EXTRACT_MODEL` | 否 | `blind` 区：经历抽取（需 `tool_choice=required`）；对齐与整理默认复用 |
| `ALIGN_BASE_URL` / `ALIGN_MODEL` / `REVIEW_MODEL` | 否 | `blind` 区：序列对齐与词表整理独立端点/模型覆盖 |
| `TALENT_PII_DIR` | 否 | 本地识别器安装目录，默认 `~/.cache/talent-search/pii` |
| `COPILOT_BASE_URL` / `COPILOT_MODEL` | 否 | `workspace` 区：整理助手与联系纪要草稿（未配时回退 `LLM_*`，生产须配独立合规端点） |
| `RESUME_BASE_URL` / `RESUME_MODEL` / `TALENT_FILES_DIR` | 否 | `offline-pii` 区：离线视觉 PDF 解析与原件目录（仅 `pool`，绝不回退其他端点） |
| `DERIVE_MODE` / `DERIVE_TOKEN` / `REVIEW_JUDGE` / `REVIEW_TOKEN` | 否 | 外部解析/整理开关与独立鉴权令牌 |
| `TALENT_SOURCE` / `TALENT_CSV_DIR` | 否 | HRIS 数据源适配器（默认合成样例） |

## 常用命令

```bash
bun run dev              # 开发服务器（localhost:3100）
bun run start            # 生产入口（先 bun run build；配置取进程环境变量）
bun run doctor           # 按部署形态体检配置、迁移状态、数据库与端点
bun run doctor --probe-ai # 按配置和协议分组实测，经历核验单独检查流式结构化输出
bun run demo             # 演示环境（127.0.0.1:3101）
bun run db:migrate       # 应用版本化 SQL 迁移并同步只读角色权限（存量库首次加 --baseline）
bun run db:upgrade-specs # 将历史搜索条件升级为规范化条件树（0007 迁移后按需执行）
bun run sync             # 同步 HRIS 数据源与公司知识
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

`src/` 严格分五层向下依赖，并额外守卫浏览器/服务端边界（由 `tests/architecture.test.ts` 静态守卫，详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```text
migrations/            版本化 SQL 迁移文件（0001–0010，生产、演示与测试三处同源）
src/kernel/            纯契约与纯代数：条件树与中文说明投影、核验代数、能力格、信任区、脱敏、DomainError
src/platform/          数据库（迁移、只读校验、RLS、Predicate SQL 投影、Conclusion、Run）、AI 运行时与计量、鉴权、审计、队列、存储
src/capabilities/      领域能力与 Capability Kernel（catalog / executor 事务预检与原子提交）
src/agents/            生成式智能体：搜索编译与核验、单条并发语料求解器、确定性 PDF 视觉解析、整理助手与联系草稿
src/surfaces/          薄入口层：按领域拆分的 RPC（rpc/）、MCP（mcp/）、HTTP/SSE（http/）、后台任务（jobs.ts）
src/routes/            TanStack Start 页面路由（只引 kernel 与 rpc）与极简 API 转发壳（api/）
src/components/        跨页产品组件与语义化 UI 基础组件（ui/，含单一 WorkspaceSplit 布局）
scripts/               CLI、迁移与条件升级工具、演示环境、验收脚本与设计系统（design-system/）
evals/                 合成验收样例
tests/                 单元测试、架构 AST 守卫、迁移与漂移守卫、组件测试与 Postgres 集成测试
```
