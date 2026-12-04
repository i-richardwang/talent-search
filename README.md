# talent-search · 人才搜索

面向 HR 与业务负责人的人才搜索工具，支持从 HRIS 任职记录和外部候选人简历中检索人才，并将匹配结果追溯到具体经历证据。

- 产品范围与核心概念：[docs/PROJECT.md](docs/PROJECT.md)
- 开发约定与架构边界：[AGENTS.md](AGENTS.md)
- 存量库升级手册：[docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)

## 本地运行

前置依赖：**Bun 1.4+** 与 **PostgreSQL 17**（无需额外扩展）。

模型端点按需配置：抽取/整理端点用于经历解析与词表整理；嵌入端点用于词表整理检索近邻参考词；查询理解端点用于 AI 搜索（未配置时仅开放关键词搜索）。完整配置见 [.env.example](.env.example)。

```bash
docker run -d --name talent-pg \
  -e POSTGRES_USER=talent -e POSTGRES_PASSWORD=talent -e POSTGRES_DB=talent \
  -p 55434:5432 postgres:17

cp .env.example .env.local
# 编辑 .env.local：配置数据库、模型端点，并用 `openssl rand -base64 32` 生成 BETTER_AUTH_SECRET
bun install
bun run db:push
bun run auth:user create --username admin --name 管理员 --role admin --org 示例科技
bun run sync
bun run dev
```

开发服务默认监听 `http://localhost:3100`，默认读取 `src/corpus/sources/sample/` 下的合成样例；启动后后台任务会自动推进经历解析与词表整理。

**数据库角色说明**：应用以表属主身份执行同步、入池、解析与整理写入；所有页面与 AI 读取均切至 `talent_reader` 角色（受行级安全策略 RLS 约束），模型生成的筛选表达式在只读角色 `talent_query` 下执行。应用的数据库用户需具备建角色权限，或预先创建这两个角色并授权给应用用户。

### 演示环境

`bun run demo` 会按需创建 `talent_demo` 数据库、灌入 29 名合成员工与 16 名合成候选人，并在 `http://127.0.0.1:3101` 启动演示服务；`bun run demo:reset` 重置库内数据（保留磁盘上的 PDF 原件与缓存）。

四个演示账号统一密码 `DemoPass2026!`：

| 用户名 | 权限与数据范围 |
| --- | --- |
| `admin` | 示例科技全组织、全部演示池、管理页 |
| `hrbp_recruiter` | 技术中心与增长中心、可维护可见人才池 |
| `biz_lead` | 技术中心、可见人才池只读 |
| `coe_analyst` | 示例科技全组织、仅内部员工 |

首次运行会生成 `.env.demo`（类 Unix 权限 `0600`），自动复用 `.env.local` 的数据库主机与模型配置并生成独立 `BETTER_AUTH_SECRET`。手动配置 `.env.demo` 时需满足：库名含 `_` 或 `-` 分隔的 `demo`/`sample`/`test`，连接串不含查询参数，文件为单行 `KEY=VALUE` 且无重复或未知键。简历原件默认存放在 `.talent-files-demo/`（可通过 `TALENT_FILES_DIR` 指定库外目录）。PDF 渲染优先调用本机 Chrome/Edge/Chromium（可用 `CHROME_PATH` 指定），未找到时降级为简易 PDF。

## 账号与权限管理

所有页面均需登录，不开放注册且无默认账号。账号按**组织范围**（多条以 `>` 分级的部门路径，上级包含下级）与**外部人才池权限**（`none` / `read` / `operate`）授权：

- 普通用户可进行搜索、管理个人/组织共享寻访清单、查看可见档案与词典；可维护账号还可上传核对简历、登记联系、管理跟进人与池成员。
- 管理员在自身数据范围内具备维护权限，并可访问「任务」「审计」「账号」管理页及「标签」页的词表复查与退回；搜索记录严格归属发起人私有，管理员也不可查看他人搜索链。
- 管理员可在账号页管理除自己外的账号（新密码由服务端生成且仅展示一次），用户可在左上角菜单修改本人密码；账号仅停用不删除。

首位管理员及服务端命令行管理通过 `auth:user` 完成（密码不回显，不写入 Web 审计；含 `>` 的组织路径需加引号）：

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

公网部署需启用 HTTPS（`BETTER_AUTH_URL` 须与浏览器访问的固定 Origin 一致），并在网关层对登录与 AI 搜索接口配置限流。

## 数据管线与数据库维护

三类后台任务同一时刻互斥运行，运行状态与日志统一在 `/tasks` 查看：

- **`sync`**（仅 CLI）：读取 HRIS 数据源，校验并切分经历；内容未变的段保留已有解析结果。
- **`derive`**：对外部经历分别抽取能力词与投入档、对齐公司岗位序列。语义版本控制待办，结果按批生效。换模型或润色提示词保留存量结果，岗位序列目录变更只重跑对齐。可在 `/tasks` 查看两项进度并开关「自动解析经历」（初始值受 `DERIVE_SCHEDULE_ENABLED` 控制）。
- **`review`**：维护能力词表。新词单次判定其同义、上位归属或非能力标记，每轮结束按当前使用人数更新标准名；误判项由管理员在 `/terms` 退回重判。

手动刷新沿用同一解析流程，可组合以下选项。刷新完成前继续使用段上已有结果。

```bash
bun run derive --retry-failed --limit 100     # 选择最多 100 段，仅重试其中失败的项目
bun run derive --refresh-extract --limit 100 # 按段刷新旧提示词哈希的抽取结果
bun run derive --refresh-align --limit 100   # 按段刷新旧提示词哈希的对齐结果
```

`--limit` 限制本次标记的存量段数。任务也会处理原来的待办。提示词和回答结构的哈希随解析结果记录，外部 HTTP/MCP 领取与提交仍以精确标准校验。语义变化时递增相应版本，日常文案修改沿用原版本。未配置解析模型时，仅为尚无短语索引的经历建立索引，任务页显示索引进度。

### 更新表结构

修改 `src/db/schema.ts` 后上线流程：

1. 停应用与后台任务，全量备份 Postgres 并验证可恢复性（备份含业务数据，严禁入库）；
2. 如改动视图定义，先手动 `DROP VIEW` 旧视图；
3. 运行 `bun run db:push` 并逐项核对差异（禁止盲用 `--force`）；
4. 启动应用（进程首次读取前自动安装 RLS 策略条件）。

存量环境升级步骤见 [docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)。PDF 原件按 SHA-256 存于 `TALENT_FILES_DIR`（默认 `.talent-files/`），多实例部署须共享持久卷，备份恢复须同时覆盖数据库与原件目录。

## 接入 HRIS 数据源

所有数据源适配器均实现 [`src/corpus/contract.ts`](src/corpus/contract.ts) 契约：

- **必需表**：`employees`、`assignments`（含 `>` 分级的 `department_path`）、`external`、`levels`（职级分档与档高）、`sequences`（公司现行一二级岗位序列目录）。
- **可选表**：按期记录三张（`streams`、`scales`、`records`，用于绩效/高潜等）；公司知识五张（`industries`、`companies`、`company_industries`、`company_circles`、`company_aliases`）。员工表可附带 `phone`、`email` 与人工确认的 `linked_person_id` 用于关联已有候选人。

支持两种接入方式：

1. **CSV 目录**：按 [`src/corpus/sources/csv-dir.ts`](src/corpus/sources/csv-dir.ts) 文件头规范导出 CSV，设置 `TALENT_SOURCE=csv-dir` 与 `TALENT_CSV_DIR`。
2. **自定义适配器**：实现并导出 `extract(report): Promise<SourceData>`，将 `TALENT_SOURCE` 指向该模块的绝对路径（私有适配器默认被 `.gitignore` 忽略，运行时加载，不进入构建产物；依赖包安装到根 `package.json`）。

同步支持按需分段执行：

```bash
bun run sync                  # 单事务发布完整快照
bun run sync --people-only    # 仅同步人员、经历、职级与按期记录
bun run sync --knowledge-only # 仅同步公司知识与岗位序列目录
```

AI 搜索会用命中段数较少的正则补查授权范围内的简历原文。每条正则独立计数，上限为 250 段，同时使用可见非空外部经历段数的 15% 作为门槛，小规模语料允许最多 20 段。必须与排除条件先于加分条件审核。同层内短语命中优先，简历原文补召回使用独立配额（默认为总配额的四分之一，至少 1 段）。关键词搜索沿用已有短语及未解析段的原文。原文扫描由 PostgreSQL 限时执行，部署沿用数据库内置功能。

## 模型能力与数据边界

| 能力 | 发送给模型的数据 | 未配置时的行为 |
| --- | --- | --- |
| 查询理解 / 判定 / 评分 | 用户输入、当前条件、目录聚合与词表写法、待判定/待评分经历原文（**不含姓名与工号**） | 仅开放关键词搜索 |
| PDF 简历解析 | 按需读取的整页文字、页面 PNG 图像、姓名与联系方式（**必须指向独立离线视觉端点**） | 可手工录入核对或配置后重试 |
| 联系纪要整理 | 用户粘贴的沟通原文（默认复用查询理解端点，可单独配置 `TOUCH_*`） | 使用手动表单 |
| 经历抽取与序列对齐 | 外部经历的岗位、公司与剥离联系方式后的描述 | 内置模式缺配时回退原文检索；外部模式经接口交付 |
| 词表整理 | 待判词、近邻参考词与人数 | `REVIEW_JUDGE=off` 时跳过 |
| 嵌入（Embedding） | 进词表的短说法 | 词表整理不收集待判词 |

## 外部服务与 MCP 集成

经历解析与词表整理均支持**内置模型模式**（进程内经 Streamable HTTP 调用同一套 MCP 工具）和**外部服务模式**（由外部脚本或 Agent 通过 HTTP / MCP 领题作答）。作答期间释放写者锁，结果由后台任务在写者锁内校验生效；切换内置/外部模式时同标准已接收答案继续复用。

### 启用外部模式

- **经历解析**：设置 `DERIVE_MODE=external` 与 `DERIVE_TOKEN`。
- **词表整理**：设置 `REVIEW_JUDGE=external` 与 `REVIEW_TOKEN`（两个令牌必须不同）。
- 外部取数接口均需携带 `Authorization: Bearer <TOKEN>`，经 HTTPS 或本机回环访问；外部解析取数会按涉及人员写入审计日志。

### MCP 接入（推荐外部 Agent 使用）

| 端点（相对 `BETTER_AUTH_URL`） | 启用配置 | 提供工具 | 单次请求上限 |
| --- | --- | --- | --- |
| `/api/mcp/derive` | `DERIVE_MODE=external` + `DERIVE_TOKEN` | `derive_list`、`derive_submit` | 512 KiB |
| `/api/mcp/review` | `REVIEW_JUDGE=external` + `REVIEW_TOKEN` | `review_list`、`review_submit` | 64 KiB |

反向代理需保留对外 `Host` 并透传 SSE 流。以 Codex CLI 为例：

```bash
codex mcp add talent-derive --url http://localhost:3100/api/mcp/derive --bearer-token-env-var DERIVE_TOKEN
codex mcp add talent-review --url http://localhost:3100/api/mcp/review --bearer-token-env-var REVIEW_TOKEN
```

### HTTP 接口

- **经历解析**：
  - `GET /api/derive?kind=extract|align&limit=20`（`limit` 1–100，多 worker 并行可传 `parts` 1–1024 与从 0 开始的 `part`），返回 `instructions`、`schema`、`standard` 与 `inputs`。
  - `POST /api/derive`（正文上限 512 KiB，1–100 项），提交 `{ kind, standard, results }`。`extract` 结果为 `{"items":[{"text":"...","depth":"主导|做过|提到"}]}`，`align` 结果为 `{"seq":"二级（一级）"}` 或 `{"seq":""}`，无法处理传 `{"id":..., "unable":true}`。逐项返回 `accepted` / `conflict` / `expired` / `invalid`。
- **词表整理**：
  - `GET /api/review?limit=20`：返回待判词（含 `id`、`guideIdentity`、`word`、`people`、`near`、`collectedAt`）及 `guide`。
  - `POST /api/review`（正文上限 64 KiB）：原样回传 `id`、`guideIdentity`，并提交 `judge` 与 `judgment: { why, kind, target }`（`kind` 取 `同一件事` / `属于` / `自成一项` / `不是能力`）。首次保存生效，重复提交返回 409。

## 核心配置

完整说明见 [.env.example](.env.example)，常用变量如下：

| 变量 | 必需 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 是 | PostgreSQL 17 连接串 |
| `BETTER_AUTH_SECRET` / `BETTER_AUTH_URL` | 是 | 会话密钥（≥32 字符）与固定访问 Origin |
| `LLM_BASE_URL` / `LLM_MODEL` | 否 | 查询理解、经历判定与评分端点（需支持工具调用，建议关闭 thinking） |
| `EXTRACT_BASE_URL` / `EXTRACT_MODEL` | 否 | 经历抽取端点（需支持 `tool_choice=required`）；对齐与整理默认复用 |
| `ALIGN_BASE_URL` / `ALIGN_MODEL` / `REVIEW_MODEL` | 否 | 序列对齐与词表整理独立端点/模型覆盖 |
| `EMBED_BASE_URL` / `EMBED_MODEL` / `EMBED_SPACE_ID` | 否 | 词表近邻参考词嵌入配置（更换模型或归一化须换 `EMBED_SPACE_ID`） |
| `RESUME_BASE_URL` / `RESUME_MODEL` / `TALENT_FILES_DIR` | 否 | 离线视觉 PDF 解析端点与原件存储目录 |
| `TOUCH_BASE_URL` / `TOUCH_MODEL` | 否 | 联系纪要草稿独立模型（默认复用 `LLM_*`） |
| `DERIVE_MODE` / `DERIVE_TOKEN` / `REVIEW_JUDGE` / `REVIEW_TOKEN` | 否 | 外部解析/整理开关与独立鉴权令牌 |
| `TALENT_SOURCE` / `TALENT_CSV_DIR` | 否 | 数据源适配器（默认 `csv-dir` + 仓库合成样例） |

若模型上下文放不下默认每批 160 段长经历原文，可通过 `LLM_READ_BATCH_BYTES` 限制单批 JSON 的 UTF-8 字节上限（单段超限时完整单发，不截断）。

## 常用命令

```bash
bun run dev              # 启动开发服务器（localhost:3100）
bun run demo             # 启动演示环境（127.0.0.1:3101）
bun run db:push          # 同步 Schema 至数据库
bun run sync             # 同步 HRIS 数据源
bun run derive           # 手动执行一轮经历解析
bun run query "算法,+后端" # 命令行检索
bun run ui               # 启动设计系统预览与令牌调试工具
bun run verify           # Biome 检查 + TypeScript 类型检查 + 测试 + 生产构建
```

验收脚本（测试使用临时 schema 与合成数据；`eval:extract` / `eval:review` / `eval:understand` / `eval:match` 调用实际配置的模型端点，真实用例仅留在本机）：

```bash
bun run eval             # 检索基础验收
bun run eval:extract     # 经历抽取验收
bun run eval:review      # 词表整理验收
bun run eval:understand  # 查询理解验收
bun run eval:match run   # 合成经历匹配度盲评（真实语料用 `eval:match corpus <用例.json>`，计分用 `eval:match score <批次目录>`）
```

## 代码结构

```text
src/identity/          身份特征与权限内档案比对
src/ingestion/         PDF 按页解析与简历资料发布
src/storage/           PDF 原件内容寻址存储
src/corpus/            HRIS 同步、经历解析、词表整理与数据源契约
src/db/                Drizzle Schema、数据库连接与 RLS 快照封装
src/search/            查询契约、数据目录、SQL 执行外壳、正则召回、排名与分面
src/server/            RPC、搜索链状态机、后台任务、审计与模型端点
src/routes/            TanStack Start 路由与路由私有组件/逻辑（`-` 前缀）
src/components/        跨页产品组件与通用 UI 组件（`ui/`）
src/lib/               跨层纯函数
scripts/               CLI 入口、演示环境、验收工具与设计系统（`design-system/`）
evals/                 合成验收样例
tests/                 单元测试、组件渲染测试与 Postgres 集成测试
```
