# 存量数据库升级手册

所有操作均须在**停写后的备份副本**上执行，验收通过后再切换应用连接。自 `migrations/` 版本化 SQL 迁移启用后，新版本升级统一通过 `bun run db:migrate` 完成。

更早停留在 `0001_initial` 之前（旧 `db:push` 时代）的历史库，请先检出对应历史提交将库结构升至 `0001_initial` 对齐形态，再切回当前版本执行下方的 `--baseline` 纳管步骤。

## 版本化迁移升级步骤

适用于新部署或已完成 `0001_initial` 对齐的存量数据库：

1. **停写并全量备份**：停止全部应用实例与后台任务，备份数据库与 `TALENT_FILES_DIR` 原件目录，建议记录核心表行数（`person`、`profile_source`、`experience`、`person_education`、`interview_process`、`search_turn`、`audit_event`）以便迁移后对账。
2. **执行迁移**：将 `DATABASE_URL` 指向备份副本后运行：

   ```bash
   bun run db:migrate
   ```

   - 首次纳管旧版 `db:push` 存量库时加 `--baseline`：基线登记前会自动与影子 schema 逐项比对结构，确认完全一致才登记 `0001_initial` 并依次执行后续全部迁移。
   - 若库内角色由 DBA 管理、应用账号无 `CREATEROLE` 权限，加 `--no-roles`（须预先建好 `talent_reader`、`talent_query` 并授予应用账号 `SET` 权限）。
3. **清理退役配置并体检**：确认 `.env.local` 中已移除退役的 `EMBED_*` 与 `TOUCH_*`（联系纪要草稿现复用 `COPILOT_*`），运行 `bun run doctor` 核验全部检查通过后再切换流量。

## 需要人工动作的版本注意事项

下列迁移在常规 `bun run db:migrate` 之外需要留意人工动作或停写窗口：

- **`0003_unified_source_visibility`**：若库内存在缺少同可见范围外部资料的孤立面试记录，迁移会报错中止，须先人工清理后再重跑；请确认迁移会话时区与业务时区一致。
- **`0007_canonical_condition_tree`**：若提示库中存在旧 SQL / 关键词格式搜索条件，运行幂等转换脚本并核验约束：

  ```bash
  bun run db:upgrade-specs
  ```

  无法无损转换的旧条件会列出具体记录且不改库；加 `--drop-unsupported` 会保留原名称、强度、来源与编号并标记停用（`off: "legacy"`，界面可见、不静默删除），其余条件照常转换并校验约束。全部核验通过前应用会拒绝读取旧记录。
- **`0010_unified_experience_routes`**：需扫描全部经历行，将短文字连入说法词典并将简历原文撤出 `phrase`（改为检索时就地匹配），请在停写窗口执行。同版起词表整理不再送判仅单人写过的岗位名，排队中的旧题作废重收，已判词不重判；不改写 `search_turn`。
- **`0011_copilot_message_refs`**：切换前先停止旧实例，避免旧版重复提交已部分执行的提案。启用站内助手时须以服务账号运行 `bun run pii:install`（依赖 uv，容器镜像已内置），再用 `bun run doctor` 核验本地识别器。
- **`0012_search_turn_terms`**：新增可空列 `search_turn.private_terms`，旧记录无需回填。验收时用合成公司名做连续搜索，确认首轮、追问、重试和经历核验均保留条件且出站请求不含受保护原词。
- **`0013_run_visible_private`**：收紧 `run_visible` 策略，`copilot` 与 `resume_import` 运行记录仅发起人可见，不再对 `*` 范围放行，无人工动作。

## 员工单表归档导入

适用于仍为员工单表结构的旧库。在独立数据库恢复原库备份（保留原库作回退点），停用应用与后台任务，将旧 `public` 与 `catalog` 分别重命名为 `employee_archive` 与 `catalog_archive`，新建空 `public` 并收回读者角色及 `PUBLIC` 对归档 schema 的访问权限。将 `DATABASE_URL` 指向该副本后依次执行：

```bash
bun run db:migrate
bun run db:import-employees employee_archive
```

导入脚本仅接受空目标，在单事务内迁移账号、搜索链、审计、词表、模型缓存与经历，保留段编号并转换人员键；旧经历判定缓存不导入，新版按需重算。核对人员、经历、审计条数及受限账号可见范围后再切换连接；迁移与新一轮 HRIS 同步相互独立。
