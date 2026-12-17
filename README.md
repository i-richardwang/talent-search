# talent-search · 人才搜索

面向 HR 与业务负责人的人才搜索工具，支持从 HRIS 任职记录和外部候选人简历中检索人才，并将匹配结果追溯到具体经历证据。

- 产品范围与核心概念：[docs/PROJECT.md](docs/PROJECT.md)
- 系统架构与模块装配：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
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
bun run doctor           # 按部署形态核对配置、数据库与模型端点
bun run auth:user create --username admin --name 管理员 --role admin --org 示例科技
bun run sync
bun run dev
```

开发服务默认监听 `http://localhost:3100`，默认读取 `src/capabilities/corpus/sources/sample/` 下的合成样例；启动后后台任务会自动推进经历解析与词表整理。

**数据库角色说明**：应用以表属主身份执行同步、简历入库、解析与整理写入；所有页面与 AI 读取均切至 `talent_reader` 角色（受行级安全策略 RLS 约束），模型生成的筛选表达式在只读角色 `talent_query` 下执行。应用的数据库用户需具备建角色权限，或预先创建这两个角色并授权给应用用户。

### 演示环境

`bun run demo` 会按需创建 `talent_demo` 数据库、灌入 29 名合成员工与 20 名合成候选人，并在 `http://127.0.0.1:3101` 启动演示服务；`bun run demo:reset` 重置库内数据（保留磁盘上的 PDF 原件与缓存）。

演示数据总按完整工作台灌入，启动时可选部署形态，同一份演示库随时切换对比：

```bash
bun run demo --edition search                 # 纯净寻才
bun run demo --edition sourcing --modules=+mcp # 内部寻访加个人工作台 MCP
bun run demo --edition workbench --instance 演示部门
```

`--modules` 的值以 `-` 开头时写成 `--modules=-mcp`。也可在 `.env.demo` 写 `TALENT_EDITION` / `TALENT_MODULES` / `TALENT_INSTANCE_NAME` 作为默认形态；命令行指定形态或模块时整体替换这两项。装配不合法时在连库和启动服务前直接报错退出。

四个演示账号统一密码 `DemoPass2026!`：

| 用户名 | 权限与数据范围 |
| --- | --- |
| `admin` | 示例科技全组织、全部外部资料、管理页 |
| `hrbp_recruiter` | 技术中心与增长中心；外部人才库可维护，看得到全公司可见与仅技术中心可见的资料 |
| `biz_lead` | 技术中心；外部人才库只读，看得到全公司可见与仅技术中心可见的资料 |
| `coe_analyst` | 示例科技全组织、仅内部员工 |

演示候选人中有一部分资料仅技术中心或仅产品中心可见（含历史面试记录），可切换账号对比同一人在不同账号下看到的内容。

首次运行会生成 `.env.demo`（类 Unix 权限 `0600`），自动复用 `.env.local` 的数据库主机与模型配置并生成独立 `BETTER_AUTH_SECRET`。手动配置 `.env.demo` 时需满足：库名含 `_` 或 `-` 分隔的 `demo`/`sample`/`test`，连接串不含查询参数，文件为单行 `KEY=VALUE` 且无重复或未知键。简历原件默认存放在 `.talent-files-demo/`（可通过 `TALENT_FILES_DIR` 指定库外目录）。PDF 渲染优先调用本机 Chrome/Edge/Chromium（可用 `CHROME_PATH` 指定），未找到时降级为简易 PDF。

## 部署形态

同一份代码与数据库结构按部门需要装配可选模块，启动时校验、运行中不变：

| `TALENT_EDITION` | 名称 | 启用的可选模块 | 适用场景 |
| --- | --- | --- | --- |
| `search` | 纯净寻才 | 无 | 只做内部人才搜索与档案查看 |
| `sourcing` | 内部寻访 | `sourcing` | 内部调配、梯队盘点等寻访清单协作 |
| `workbench`（默认） | 寻访工作台 | `sourcing`、`pool`、`copilot`、`mcp` | 内外一体的寻访与人才经营 |

- **可选模块**：`sourcing` 寻访清单；`pool` 外部人才库与跟进（简历上传解析、招聘批次导入、联系纪要、跟进人与历史面评）；`copilot` 站内整理助手（须与 `sourcing` 或 `pool` 同开）；`mcp` 个人访问令牌与工作台 MCP。
- **增减模块**：`TALENT_MODULES` 在形态上增减，如 `TALENT_EDITION=workbench` 加 `TALENT_MODULES=-mcp`，或 `TALENT_EDITION=search` 加 `TALENT_MODULES=+mcp`（令牌只能签「仅查看」）；不设 `TALENT_EDITION` 时也可直接列出模块（如 `sourcing,copilot`），`none` 表示只保留搜索。
- **实例名**：`TALENT_INSTANCE_NAME`（最多 30 个字）显示在页面标题与登录页，用于区分多个部门的部署。
- **关闭即不出现**：关闭的模块在页面、导航、AI 提示词、MCP 工具与后台任务中都不出现，管理员也用不了；在职员工入职前的工作经历属于搜索内核，纯净寻才照样能按它检索。数据库始终是同一套结构，开启或关闭模块不需要迁移数据。

`bun run doctor` 按当前形态核对：装配是否合法、数据库版本与表结构、模块视图门控、`talent_reader` / `talent_query` 角色是否就绪，以及当前形态用得到的模型端点与原件目录。未启用模块的配置只说明无需配置、配了也不生效，不当作问题；有错误时以非零码退出。

### 按形态最小配置速查

以只做内部人才搜索的部门独立部署为例（**纯净寻才 `search`**），只需配置基础项与搜索/解析模型，无需 `RESUME_*`、`TOUCH_*`、`COPILOT_*` 与 `TALENT_FILES_DIR`：

```dotenv
TALENT_EDITION=search
TALENT_INSTANCE_NAME=示例部门
DATABASE_URL=postgresql://talent:talent@127.0.0.1:5432/talent
BETTER_AUTH_SECRET=<至少 32 字符随机密钥>
BETTER_AUTH_URL=http://localhost:3100
LLM_BASE_URL=https://llm.example/v1
LLM_MODEL=<查询理解模型>
```

需要内部短名单协作时将 `TALENT_EDITION` 改为 `sourcing` 即可；需要完整外部人才库、跟进、站内整理助手与 MCP 时改为 `workbench`（或省略，默认即 `workbench`），再按需补配 `RESUME_*`、`TALENT_FILES_DIR`、`COPILOT_*`。上述 `bun` 命令在 macOS、Linux 与 Windows PowerShell 下用法一致；生产部署在同步后执行 `bun run build && bun run preview`。

## 账号与权限管理

所有页面均需登录，不开放注册且无默认账号。账号按**组织范围**（多条以 `>` 分级的部门路径，上级包含下级）与**外部人才库权限**（`none` / `read` / `operate`，界面显示为关闭 / 只读 / 可维护）授权：

- 普通用户可进行搜索、管理个人/组织共享寻访清单、查看可见档案与词典；可维护账号还可上传核对简历、登记联系、管理跟进人，并删除自己上传的外部资料。
- 每份外部资料（PDF 简历或批量导入档案）在上传、确认入库或批量导入时选择可见范围：「全公司可见」对所有开通外部人才库的账号开放；「仅指定组织可见」只对数据范围覆盖该组织的账号开放，组织只能从上传者本人的数据范围里选。
- 管理员在自身数据范围内具备维护权限，可删除任何人上传的外部资料，并可访问「任务」「审计」「账号」管理页及「标签」页的词表复查与退回；搜索记录严格归属发起人私有，管理员也不可查看他人搜索链。
- 管理员可在账号页管理除自己外的账号（新密码由服务端生成且仅展示一次），用户可在左上角菜单修改本人密码；账号仅停用不删除。
- 未启用的模块对所有账号都不开放，管理员也不例外。未启用外部人才库时账号页不显示该权限，新建普通账号默认 `external_pool_access = 'none'`（后续启用 `pool` 后由管理员按需授权），账号上原先已有的档位原样保留并在重新启用后生效；此时用 `auth:user` 设置该权限会提示保存后待启用才生效。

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
- **`derive`**：对外部经历独立执行能力抽取与岗位序列对齐，按显式语义版本分批生效（润色提示词或换模型保留存量结果，序列目录变更仅重跑对齐）。可在 `/tasks` 查看两项进度并开关「自动解析经历」（初始值受 `DERIVE_SCHEDULE_ENABLED` 控制）。
- **`review`**：维护能力词表。新词单次判定其同义、上位归属或非能力标记，每轮结束按当前使用人数更新标准名；误判项由管理员在 `/terms` 退回重判。

如需对存量经历定向重跑，可通过 CLI 显式刷新（刷新完成前继续使用已有结果，`--limit` 限制单次标记段数）：

```bash
bun run derive --retry-failed --limit 100     # 重试失败段
bun run derive --refresh-extract --limit 100  # 刷新旧提示词哈希的抽取结果
bun run derive --refresh-align --limit 100    # 刷新旧提示词哈希的对齐结果
```

### 更新表结构

修改 `src/platform/db/schema.ts` 后上线流程：

1. 停应用与后台任务，全量备份 Postgres 并验证可恢复性（备份含业务数据，严禁入库）；
2. 如改动视图定义，先手动 `DROP VIEW` 旧视图；
3. 运行 `bun run db:push` 并逐项核对差异（禁止盲用 `--force`）；
4. 启动应用（进程首次读取前自动安装 RLS 策略条件）。

存量环境升级步骤见 [docs/DATABASE-UPGRADE.md](docs/DATABASE-UPGRADE.md)。PDF 原件按 SHA-256 存于 `TALENT_FILES_DIR`（默认 `.talent-files/`），多实例部署须共享持久卷，备份恢复须同时覆盖数据库与原件目录。

## 接入 HRIS 数据源

所有数据源适配器均实现 [`src/capabilities/corpus/contract.ts`](src/capabilities/corpus/contract.ts) 契约：

- **必需表**：`employees`、`assignments`（含 `>` 分级的 `department_path`）、`external`、`levels`（职级分档与档高）、`sequences`（公司现行一二级岗位序列目录）。
- **可选表**：按期记录三张（`streams`、`scales`、`records`，用于绩效/高潜等）；公司知识五张（`industries`、`companies`、`company_industries`、`company_circles`、`company_aliases`）。员工表可附带 `phone`、`email` 与人工确认的 `linked_person_id` 用于关联已有候选人。

支持两种接入方式：

1. **CSV 目录**：按 [`src/capabilities/corpus/sources/csv-dir.ts`](src/capabilities/corpus/sources/csv-dir.ts) 文件头规范导出 CSV，设置 `TALENT_SOURCE=csv-dir` 与 `TALENT_CSV_DIR`。
2. **自定义适配器**：实现并导出 `extract(report): Promise<SourceData>`，将 `TALENT_SOURCE` 指向该模块的绝对路径（私有适配器默认被 `.gitignore` 忽略，运行时加载，不进入构建产物；依赖包安装到根 `package.json`）。

同步支持按需分段执行：

```bash
bun run sync                  # 单事务发布完整快照
bun run sync --people-only    # 仅同步人员、经历、职级与按期记录
bun run sync --knowledge-only # 仅同步公司知识与岗位序列目录
```

## 模型能力与数据边界

| 能力 | 发送给模型的数据 | 未配置时的行为 |
| --- | --- | --- |
| 查询理解 / 判定 / 评分 | 用户输入、当前条件、目录聚合与词表写法、待判定/待评分经历原文（**不含姓名与工号**） | 仅开放关键词搜索 |
| PDF 简历解析（`pool`） | 按需读取的整页文字、页面 PNG 图像、姓名与联系方式（**必须指向独立离线视觉端点**） | 可手工录入核对或配置后重试 |
| 联系纪要整理（`pool`） | 用户粘贴的沟通原文（默认复用查询理解端点，可单独配置 `TOUCH_*`） | 使用手动表单 |
| 站内整理助手（`copilot`） | 用户的话、当前页面的搜索与清单名、已选人员、按本人数据范围读到的人员资料、清单与搜索结果（可单独配置 `COPILOT_*`；替用户发起的搜索只把需求交给查询理解端点） | 隐藏入口 |
| 经历抽取与序列对齐 | 外部经历的岗位、公司与剥离联系方式后的描述 | 内置模式缺配时回退原文检索；外部模式经接口交付 |
| 词表整理 | 待判词、近邻参考词与人数 | `REVIEW_JUDGE=off` 时跳过 |
| 嵌入（Embedding） | 进词表的短说法 | 词表整理不收集待判词 |

## 外部服务与 MCP 集成

经历解析与词表整理均支持**内置模型模式**（进程内直接领题，模型每批一次结构化作答后交卷，与外部共用同一队列、回答格式与回执校验）和**外部服务模式**（由外部脚本或 Agent 通过 HTTP / MCP 领题作答）。作答期间释放写者锁，结果由后台任务在写者锁内校验生效；切换内置/外部模式时同标准已接收答案继续复用。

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

### 个人工作台 MCP（`/api/mcp/workspace`）

启用 `mcp` 模块后，每个账号可在账号菜单「访问令牌」里签发个人访问令牌（「仅查看」或「查看与维护」，有效期 30 / 90 / 365 天或长期有效），把自己的 AI 助手连到 `/api/mcp/workspace`，请求带 `Authorization: Bearer <令牌>`。令牌明文只在签发时显示一次，库里只存 SHA-256 摘要；每个账号最多同时保留 10 个有效令牌。

- **权限**：有效能力 = 账号能力 ∩ 令牌范围，外部令牌永不获得账号管理、任务、审计与词表复查能力；读取一律按本人数据范围经行级安全执行，与网页上看到的一致。停用账号即撤销其全部令牌，恢复账号不会让旧令牌复活。
- **读工具**：`find_people`、`get_person_profile`、`search_talent`（关键词检索，不建搜索记录、不调模型）、`discover_catalog`（人才库的取值分布与公司、部门、学校写法，只回人数、不含具体的人）、`list_recent_searches` 与 `get_search_turn`（本人发起的搜索及其结果，只认发起人本人），配置了查询理解端点时另有 `ask_search`（用一句话需求发起一次 AI 搜索，记入本人的搜索记录；需求只交给查询理解，客户端带 `progressToken` 时推送进度，取消请求即停止并记为已停止），启用寻访清单时另有 `list_sourcing_lists`、`get_sourcing_list`，有外部人才库查看权限时另有 `list_candidates`，有外部人才库维护权限时另有 `list_follow_ups`、`list_assignees`。当前账号没有清单写入或外部人才库维护权限时，只能签「仅查看」令牌。
- **写工具**（仅「查看与维护」令牌）：`preview_operations` 只读预检，逐项给出 `ready` / `needs_confirm` / `blocked`、前后对比与提醒；`commit_operations` 逐项委托既有业务服务执行并逐项回执。可表达的操作只有登记或修改本人联系、新建或修改清单信息、清单加人 / 改阶段备注 / 移出、归档或恢复清单、调整跟进人；删除外部资料、删除整份清单、删除联系记录与账号管理不在操作契约内。
- **审计**：读人详情、搜索、返回非空人员名单与预检前先写访问审计（写不成则请求失败）；成功写入的一批合记一条「维护人才数据」审计，注明经由的令牌前缀；签发与撤销令牌记入账号类审计。
- **防线**：与其他 MCP 一样校验 `Host` 与 `Origin`，单次请求体上限 128 KiB；令牌无效、过期或已撤销返回 `401` 与 `WWW-Authenticate: Bearer realm="talent-search-workspace"`。

```bash
claude mcp add --transport http talent-search https://<站点>/api/mcp/workspace --header "Authorization: Bearer $TALENT_TOKEN"
codex mcp add talent-search --url https://<站点>/api/mcp/workspace --bearer-token-env-var TALENT_TOKEN
```

### 站内整理助手

启用 `copilot` 模块后，已登录用户可从导航栏「整理助手」、`⌘K` 里的「打开整理助手」或 `⌘J` / `Ctrl+J` 打开右侧抽屉，用一句话交代要做的事（找人、看某次搜索的结果、登记联系、把人加进清单、改阶段、调整跟进人等）。助手与个人工作台 MCP 共用同一套只读查询能力（含按需求发起搜索），另只有一个预检用的 `propose_operations`：它把整理好的操作逐项预检后交给页面，**拿不到 `commit_operations`**，不会自行改任何数据。

- **确认清单**：可执行项默认勾选；在他人跟进保护期内的项不勾选，勾上「确认已沟通并接管」后重新预检；不能执行的项置灰并写明原因；登记联系、修改联系与清单成员可就地修改后重新预检；同名分不清的人列出候选人，选中后补成一项操作。点「确认执行」才经 `commitWorkspaceOps` 逐项提交并显示回执，审计与外部令牌写入同一口径。
- **上下文**：抽屉读取当前页面发布的搜索、清单、已选的人与正在查看的人，以标签显示在输入框上方；对话只存在浏览器里，「新对话」即清空，不建表、不落库。
- **找人**：助手替用户发起的搜索与在搜索页输入一句话完全一样，记入本人的搜索记录，回复下方给出打开结果的入口。交给查询理解的只有那一句需求：对话、页面信息与人名都不带过去，需求里出现页面上的人名会被拒绝。
- **边做边说**：抽屉经 `POST /api/copilot`（仅同源、凭登录会话，正文上限 512 KiB）以 SSE 接收正在做的事与逐字回复；点停止即中止模型调用和其中发起的搜索（该次搜索记为已停止，可在搜索页重试）。
- **权限**：读写都按本人账号能力与数据范围执行；不负责外部候选人的账号拿不到跟进类查询，也不会被引导去登记联系。端点未配置时不显示入口。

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
| `TALENT_EDITION` / `TALENT_MODULES` / `TALENT_INSTANCE_NAME` | 否 | 部署形态（默认 `workbench`）、模块增减与实例名，见「部署形态」 |
| `LLM_BASE_URL` / `LLM_MODEL` | 否 | 查询理解、经历判定与评分端点（需支持工具调用，建议关闭 thinking） |
| `EXTRACT_BASE_URL` / `EXTRACT_MODEL` | 否 | 经历抽取端点（需支持 `tool_choice=required`）；对齐与整理默认复用 |
| `ALIGN_BASE_URL` / `ALIGN_MODEL` / `REVIEW_MODEL` | 否 | 序列对齐与词表整理独立端点/模型覆盖 |
| `EMBED_BASE_URL` / `EMBED_MODEL` / `EMBED_SPACE_ID` | 否 | 词表近邻参考词嵌入配置（更换模型或归一化须换 `EMBED_SPACE_ID`） |
| `RESUME_BASE_URL` / `RESUME_MODEL` / `TALENT_FILES_DIR` | 否 | 离线视觉 PDF 解析端点与原件存储目录（仅 `pool`） |
| `TOUCH_BASE_URL` / `TOUCH_MODEL` | 否 | 联系纪要草稿独立模型（仅 `pool`，默认复用 `LLM_*`） |
| `COPILOT_BASE_URL` / `COPILOT_MODEL` | 否 | 站内整理助手端点（仅 `copilot`；依次回退 `TOUCH_*`、`LLM_*`；单次请求超时 `COPILOT_TIMEOUT_MS`，默认 60 秒） |
| `DERIVE_MODE` / `DERIVE_TOKEN` / `REVIEW_JUDGE` / `REVIEW_TOKEN` | 否 | 外部解析/整理开关与独立鉴权令牌 |
| `TALENT_SOURCE` / `TALENT_CSV_DIR` | 否 | 数据源适配器（默认 `csv-dir` + 仓库合成样例） |

若模型上下文放不下默认每批 160 段长经历原文，可通过 `LLM_READ_BATCH_BYTES` 限制单批 JSON 的 UTF-8 字节上限（单段超限时完整单发，不截断）。

## 常用命令

```bash
bun run dev              # 启动开发服务器（localhost:3100）
bun run doctor           # 按部署形态核对配置、数据库与模型端点
bun run demo             # 启动演示环境（127.0.0.1:3101，可加 --edition search|sourcing|workbench）
bun run db:push          # 同步 Schema 至数据库
bun run sync             # 同步 HRIS 数据源
bun run derive           # 手动执行一轮经历解析
bun run query "算法,+后端" # 命令行检索
bun run ui               # 启动设计系统预览与令牌调试工具
bun run icons            # 按标志图形与主色重新生成 public/ 下的图标与应用清单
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

`src/` 分五层，只向下依赖（`tests/architecture.test.ts` 守卫），分层说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#三依赖方向与代码组织)。

```text
src/kernel/            纯类型与纯函数：模块清单、能力格、信任区、日期、工作台操作结构
src/platform/          数据库（Schema、RLS 快照、沙箱、语料写者锁）、模型运行时与信任区路由、鉴权、审计、队列、存储、运行态部署装配
src/capabilities/      领域能力：搜索、语料（HRIS 同步、经历解析、词表整理与数据源契约）、简历资料发布、人员、寻访、人才库、管理；能力声明与执行器
src/agents/            调模型的智能体：搜索理解与判定、语料解析、简历视觉解析、整理助手与联系纪要草稿
src/surfaces/          对外入口：RPC（`rpc/`）、MCP（`mcp/`）、HTTP 流与接口（`http/`）、后台任务注册（`jobs.ts`）
src/routes/            TanStack Start 路由与路由私有组件/逻辑（`-` 前缀）
src/components/        跨页产品组件与通用 UI 组件（`ui/`）
scripts/               CLI 入口、演示环境、验收工具与设计系统（`design-system/`）
evals/                 合成验收样例
tests/                 单元测试、组件渲染测试与 Postgres 集成测试
```
