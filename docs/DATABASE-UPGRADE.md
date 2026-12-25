# 存量数据库升级手册

所有操作均须在**停写后的备份副本**上执行，验收通过后再切换应用连接。自 `migrations/` 版本化 SQL 迁移启用后，新版本升级统一通过 `bun run db:migrate` 完成；历史 `db:push` 章节仅保留给仍停留在更早版本的库参考。

## 升级到助手搜索保护词（`0012`）

切换前执行 `bun run db:migrate`。`search_turn.private_terms` 为可空的 JSONB 列，存放当前搜索链仅在本地使用的原词，沿用搜索记录的行级权限。旧记录无需回填。验收时用合成的公司名做连续搜索，确认首轮、追问、重试和经历核验都能保留原有条件且请求中不含受保护原词。

## 升级到助手人员引用（`0011`）

已有版本化数据库执行 `bun run db:migrate`。迁移给 `copilot_message` 增加可空的 `refs` 列，旧消息保留原文，不推断历史人名。部分确认进度保存在原提案中。切换前请停止旧实例，避免旧版再次提交已部分执行的提案。

启用站内助手时以服务账号运行 `bun run pii:install`（依赖 uv，容器镜像已内置），再用 `bun run doctor` 验证本地识别器。仅用合成样例验证重名引用、分批确认与断线续读。

## 升级到版本化迁移与六原语架构（`0001`–`0010`）

适用于已完成「从按搜索链判定升级到按人核验」（即处于旧版 `db:push` 最新结构）的存量数据库。更早版本须先按下方对应历史章节升至 `0001_initial` 结构后再执行本节。

1. **停写并全量备份**：停止全部旧应用实例与后台任务，对数据库与 `TALENT_FILES_DIR` 目录完成备份。强烈建议先在停写副本上演练并做迁移前后核心表行数（`person`、`profile_source`、`experience`、`person_education`、`interview_process`、`search_turn`、`audit_event`）对账。
2. **纳管基线并自动执行 `0002`–`0010`**：将 `DATABASE_URL` 指向备份副本并运行：

   ```bash
   bun run db:migrate --baseline
   ```

   - 若库内角色由 DBA 管理、应用账号无 `CREATEROLE` 权限，加 `--no-roles`（须事先建好 `talent_reader`、`talent_query` 并授予应用账号 `SET` 权限）。
   - `0001` 基线登记前会自动与影子 schema 逐项比对 860+ 对象结构，确认完全一致才登记，随后在事务内依次应用：
     - `0002_hot_path_indexes`：热路径索引与不区分大小写/空白的公司别名匹配；
     - `0003_unified_source_visibility`：统一来源与可见标签模型（如库内存在缺少同范围外部资料的孤立面试记录会显式报错中止，须先人工清理后再重跑；请确认迁移会话时区与业务时区一致）；
     - `0004_unified_conclusion`：合并核验缓存至统一 `conclusion` 表，清理旧 `derive_request`、`completion_cache`、`embedding_cache` 与 `experience` 8 个旧追踪列（词表待判队列清空，升级后按需重判）；
     - `0005_operations_audit`：新增 `operation_commit`、全渠道审计列、幂等资源查看索引、`search_turn` RLS 与按当前跟进人计算的保护期视图；
     - `0006_unified_run`：新增统一 `run` / `run_event` 表，清理 `search_turn` 旧轮询列；
     - `0007_canonical_condition_tree`：移除旧 `spec.query` 外壳并添加规范化条件树约束；
     - `0008_primitives_hardening`：`person_touch` 补 `recorded_day` 统一有效联系日、`operation_commit` 补 `ops_hash`、`copilot_message` 移除 `running` 状态与旧占位索引、`audit_event` 补全历史 `channel` 并收紧非空约束、`sourcing_list_visible` 复用统一组织谓词；
     - `0009_search_conclusion_hardening`：建立 `conclusion_assess_prefix` 前缀索引（旧版 `assess-v3` 核验结论随用随重验）、将历史条件树中旧 `coalesceBlank` 递归等价升级为统一 `includeNull`；
     - `0010_unified_experience_routes`：经历可检索的文字增加任职部门与公司，所有经历连上登记的短文字；简历原文撤出没有行级安全的 `phrase`，改为检索时在经历行里就地匹配（不动 `extract_applied`，已有核验结论照旧有效）。不改 `search_turn`：按词排除默认只看任职记录、岗位与技能，这条限制在执行时推导，历史条件不会因新增来源多排除人。需要扫一遍全部经历，请在停写窗口执行。同一版起词表整理不再送判只有一个人写过的岗位名，还在排队的词会作废后重新收集，已判过的词不重判。
3. **升级历史搜索条件树**：若 `0007` 提示库中存在旧 SQL/关键词格式搜索条件，运行幂等转换脚本并核验约束：

   ```bash
   bun run db:upgrade-specs
   ```

   转换器在无法无损转成条件树时会列出具体记录并不修改库；加 `--drop-unsupported` 会将换不了的旧条件保留原名称、强度、来源与编号并标为停用（`off: "legacy"`，界面可见且不静默删除），其余条件照常转换并校验约束。全部核验通过前，应用会拒绝读取以防静默语义漂移。
4. **清理退役配置并体检**：从 `.env.local` 移除已退役的 `EMBED_*` 与 `TOUCH_*` 变量（联系纪要草稿现复用 `COPILOT_*`），运行 `bun run doctor` 确认全部检查通过后再切换流量。

## 从按搜索链判定升级到按人核验

适用于仍有 `search_turn.attempt_heartbeat_at` 和 `experience_verdict.root_turn_id` 的版本。停写并停止旧实例，在备份副本上核对搜索记录数，保留原库用于回退。旧的二值判定缺少核验版本和原文证据，不能直接作为跨账号共享结论。下列 SQL 只清空旧判定缓存，并保留历史搜索条件、自然语言轨迹和审计记录。

```sql
begin;
alter table public.search_turn drop constraint if exists search_turn_done;
update public.search_turn
   set attempt = null, attempt_started_at = null, attempt_fault = null,
       trace = null, attempt_done = false
 where raw_text is null;
alter table public.search_turn drop column if exists attempt_heartbeat_at;
alter table public.search_turn add constraint search_turn_compile_done
  check (case when raw_text is null then attempt is null and not attempt_done
              else attempt_done = (spec is not null) end);
drop table public.experience_verdict;
commit;
```

将 `DATABASE_URL` 指向副本并执行 `bun run db:push`，按 `schema.ts` 重建空的三态缓存。此版本不修改视图。更早版本若还需升级视图，先按相应章节清理旧视图，再统一推送。启动新版本前核验下列结果，前两项均应为 0，最后一项应显示两个指定的检查约束和三列缓存主键。

```sql
select count(*) from information_schema.columns
 where table_schema = 'public'
   and ((table_name = 'search_turn' and column_name = 'attempt_heartbeat_at')
     or (table_name = 'experience_verdict' and column_name in ('root_turn_id','fits','score_text_key')));
select count(*) from public.search_turn
 where case when raw_text is null then attempt is not null or attempt_done
            else attempt_done <> (spec is not null) end;
select conname, pg_get_constraintdef(oid) from pg_constraint
 where (conrelid = 'public.search_turn'::regclass and conname = 'search_turn_compile_done')
    or (conrelid = 'public.experience_verdict'::regclass
        and (conname = 'experience_verdict_tri_state_v1' or contype = 'p'));
```

在副本上用两个范围不同的账号抽查旧搜索、关键词检索和核验，确认未授权人员不可见后切换连接。回退时停止新实例并恢复备份和旧应用版本。

已建好三态缓存的库升级到带规约摘要的核验版本（`assess-v3:`）时无需改结构：旧版本的结论不再命中，随用随重新核验。旧行可在停写后清理：`delete from public.experience_verdict where rubric_version not like 'assess-v3:%';`

## 从 549f7202 升级：移除名单导出与按模块装配

本版有两处视图与读取策略变化，一次删视图、一次推送即可同时完成：

- 移除名单导出：`public.person_card` 去掉只为导出核对服务的 `access_key` 列，内嵌同一段名片查询的 `catalog.person` 随之变化。历史审计里的「导出名单」事件照常显示。
- 按模块装配：外部人才库（外部资料、联系记录、跟进人、待确认导入、面试记录）与寻访清单的视图和读取策略改为读事务级设置 `talent.modules`，应用每次读取时按 `TALENT_EDITION` / `TALENT_MODULES` 写入；未写入时一律视为未启用。升级后切换形态只需改环境变量并重启应用，不再改库。

表与审计约束都不变。`drizzle-kit push` 不能就地改视图，也不维护读取策略的条件，步骤如下：

1. 在停写备份副本上删除 `public` 与 `catalog` 下的全部视图（若自定义了 `TALENT_CATALOG_SCHEMA`，将下面 SQL 中的 `'catalog'` 替换为实际 schema 名），依赖它们的读取策略随之删除，下一步重建：

   ```sql
   do $$ declare v record; begin
     for v in select schemaname, viewname from pg_views where schemaname in ('public', 'catalog') loop
       execute format('drop view if exists %I.%I cascade', v.schemaname, v.viewname);
     end loop;
   end $$;
   ```

2. 将 `DATABASE_URL` 指向该副本运行 `bun run db:push` 重建视图与读取策略，再用新版本启动应用：首次读取时按 `src/platform/db/schema.ts` 装上读取策略的条件。

3. 切换前确认：

   ```sql
   select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'person_card' and column_name = 'access_key';
   -- 期望 0
   select count(*) from pg_policies
    where schemaname = 'public' and policyname in ('person_touch_visible', 'sourcing_list_visible')
      and qual like '%talent.modules%';
   -- 期望 2（应用启动并完成一次读取之后）
   select count(*) from pg_views
    where ((schemaname = 'public' and viewname in ('scope_member', 'visible_profile', 'visible_segment', 'person_card'))
        or (schemaname = 'catalog' and viewname in ('person', 'experience', 'education', 'touch', 'interview', 'interview_round')))
      and definition like '%talent.modules%';
   -- 期望 10（完整视图清单以 src/platform/db/schema.ts 的 MODULE_GATED_*_VIEWS 为准；若缺失门控，应用首次读取与 bun run doctor 会直接报错）
   ```

## 从 55888841 升级：个人访问令牌与工作台维护审计

适用于 `audit_event` 上仍是约束 `audit_event_actor_subject` 的数据库。本版新增 `api_token` 表（个人访问令牌，只存 SHA-256 摘要），审计新增 `create-token`、`revoke-token`（账号类事件，`account_id` 为令牌所属账号）与 `workspace-op`（必须带操作摘要 `text`，`person_ids` 为空或不含空元素的非空数组）。`drizzle-kit push` 不比较同名 CHECK 约束的表达式，所以约束改名为 `audit_event_actor_subject_v2`；新约束只放宽、不收紧，存量审计行全部满足。

1. 在停写备份副本上删除旧约束：

   ```sql
   begin;
   alter table public.audit_event drop constraint if exists audit_event_actor_subject;
   commit;
   ```

2. 将 `DATABASE_URL` 指向该副本运行 `bun run db:push`，建立 `api_token`（含唯一索引 `api_token_token_hash_unique`、索引 `api_token_user`、约束 `api_token_fields`）与约束 `audit_event_actor_subject_v2`。本版没有改视图与读取策略，无需删视图。

3. 切换前确认：

   ```sql
   select array_agg(conname order by conname) as checks
     from pg_constraint where conrelid = 'public.audit_event'::regclass and contype = 'c';
   -- 期望 {audit_event_actor_subject_v2}
   select to_regclass('public.api_token') is not null as token_table,
          (select count(*) from public.api_token) as tokens;
   -- 期望 true, 0
   ```

升级后停用账号会同时撤销其名下全部有效令牌；恢复账号不会让旧令牌复活，需本人重新签发。

## 从 1bdcb109 升级：单一外部人才库与资料可见范围

适用于仍有 `talent_pool`、`pool_member` 两张表的数据库。升级后外部资料不再按池归属，每份外部资料、待确认导入和面试记录各自带可见范围（`visibility` 为 `public` 或 `org`，`org` 时 `org_path` 为可见组织）；原来的池按自身的可见范围折算，可见范围相同的多个池合并为一份。

先在多池版本上完成本手册其他适用章节里 `db:push` 之前的步骤，再停用应用、解析调度和外部领题提交，在停写备份副本上做下面三件事。

1. 预查面试记录的归属。旧面试记录挂在人身上，升级后归最初导入它的招聘批次资料所在的范围；同一个人在多个范围都有招聘批次资料时，列出来人工确认：

   ```sql
   select s.person_id, array_agg(distinct coalesce(p.org_path, '全公司')) as ranges
   from public.profile_source s join public.talent_pool p on p.id = s.pool_id
   where s.source_kind = 'recruiting_batch'
     and exists (select from public.interview_process ip where ip.person_id = s.person_id)
   group by s.person_id
   having count(distinct (p.visibility, coalesce(p.org_path, ''))) > 1;
   ```

2. 执行迁移事务（任一步失败整体回滚）。同一范围内加池复制出的原件副本只留最早一份，招聘批次只留最新一份；各范围只有最新一版资料挂检索经历；联系方式按项合并到该范围最新一版资料里，手机与邮箱身份随之保留；教育只留最新一版写明的逐段教育；最后删去两张池表：

   ```sql
   begin;

   do $$ begin
     if to_regclass('public.talent_pool') is null or to_regclass('public.pool_member') is null then
       raise exception '目标库没有 talent_pool / pool_member，不适用本节';
     end if;
   end $$;

   -- 视图与依赖它们的读取策略随后由 db:push 按新定义重建。
   do $$ declare v record; begin
     for v in select schemaname, viewname from pg_views where schemaname in ('public', 'catalog') loop
       execute format('drop view if exists %I.%I cascade', v.schemaname, v.viewname);
     end loop;
   end $$;

   create temp table pool_range on commit drop as
     select id as pool_id, visibility, org_path from public.talent_pool;

   -- 外部资料：池 → 可见范围
   alter table public.profile_source add column visibility text, add column org_path text;
   update public.profile_source s set visibility = r.visibility, org_path = r.org_path
     from pool_range r where r.pool_id = s.pool_id;

   -- 同一范围内的重复资料：同一原件留最早的一份（加池复制出的副本删去），招聘批次留最新的一份。
   create temp table duplicate_profile on commit drop as
     select id, keep, source_kind from (
       select id, source_kind, first_value(id) over w as keep, row_number() over w as n
       from public.profile_source where source_kind = 'pdf_resume'
       window w as (partition by resume_file_id, person_id, visibility, coalesce(org_path, '') order by seq)
     ) d where n > 1
     union all
     select id, keep, source_kind from (
       select id, source_kind, first_value(id) over w as keep, row_number() over w as n
       from public.profile_source where source_kind = 'recruiting_batch'
       window w as (partition by person_id, visibility, coalesce(org_path, '') order by captured_at desc, seq desc)
     ) d where n > 1;
   create temp table linked_before on commit drop as
     select distinct pe.experience_id from public.profile_experience pe
     join public.profile_source s on s.id = pe.profile_id where s.visibility is not null;
   insert into public.profile_experience(profile_id, person_id, experience_id)
     select d.keep, pe.person_id, pe.experience_id
     from duplicate_profile d join public.profile_experience pe on pe.profile_id = d.id
     where d.source_kind = 'pdf_resume'
     on conflict do nothing;
   delete from public.profile_source where id in (select id from duplicate_profile);

   -- 每人每个范围的最新一版；检索经历、教育与联系方式身份只随它生效。
   create temp table range_latest on commit drop as
     select distinct on (person_id, visibility, coalesce(org_path, ''))
       id, person_id, pool_id, visibility, org_path, parsed
     from public.profile_source where visibility is not null
     order by person_id, visibility, coalesce(org_path, ''), captured_at desc, seq desc;

   -- 旧版联系方式按池存在 pool_member（已与同池上一版合并）。同一范围有多个池时逐项合并：
   -- 最新一版所在池的优先，其余池补空缺；合并结果写进该范围最新一版资料。
   create temp table range_contact on commit drop as
     select distinct on (l.id, c.key) l.id as profile_id, l.person_id, c.key as field, c.value, m.pool_id
     from range_latest l
     join pool_range r on r.visibility = l.visibility and r.org_path is not distinct from l.org_path
     join public.pool_member m on m.pool_id = r.pool_id and m.person_id = l.person_id
     cross join jsonb_each_text(m.contacts) c
     where c.key in ('phone', 'email', 'wechat') and c.value <> ''
     order by l.id, c.key, (m.pool_id = l.pool_id) desc, m.pool_id;
   update public.profile_source s set parsed = jsonb_set(s.parsed, '{contacts}', jsonb_build_object(
       'phone', coalesce((select value from range_contact rc where rc.profile_id = s.id and rc.field = 'phone'), ''),
       'email', coalesce((select value from range_contact rc where rc.profile_id = s.id and rc.field = 'email'), ''),
       'wechat', coalesce((select value from range_contact rc where rc.profile_id = s.id and rc.field = 'wechat'), '')))
     where s.id in (select id from range_latest);

   delete from public.profile_experience pe using public.profile_source s
     where pe.profile_id = s.id and s.visibility is not null
       and not exists (select from range_latest l where l.id = s.id);
   delete from public.experience e
     where e.id in (select experience_id from linked_before)
       and not exists (select from public.profile_experience pe where pe.experience_id = e.id);
   delete from public.phrase p
     where not exists (select from public.experience_phrase ep where ep.phrase_id = p.id);

   -- 身份：手机与邮箱只留合并后联系方式所取自的那个池的那份；招聘编号只在该范围仍有批次资料时保留。
   alter table public.person_identity add column visibility text, add column org_path text;
   update public.person_identity i set visibility = r.visibility, org_path = r.org_path
     from pool_range r where r.pool_id = i.origin;
   delete from public.person_identity i
     where i.origin <> 'hris' and i.kind in ('phone', 'email')
       and not exists (select from range_contact rc
         where rc.person_id = i.person_id and rc.field = i.kind and rc.pool_id = i.origin);
   delete from public.person_identity i
     where i.kind = 'candidate_id' and not exists (
       select from public.profile_source s where s.source_kind = 'recruiting_batch'
         and s.person_id = i.person_id and s.visibility = i.visibility
         and s.org_path is not distinct from i.org_path);
   delete from public.person_identity a using public.person_identity b
     where a.ctid > b.ctid and a.kind = b.kind and a.value = b.value and a.person_id = b.person_id
       and a.visibility is not distinct from b.visibility and a.org_path is not distinct from b.org_path;
   alter table public.person_identity drop column origin;

   -- 教育：只留各范围最新一版写明的逐段教育；只有最高学历汇总的由检索目录按资料补出。
   alter table public.person_education add column visibility text, add column org_path text;
   update public.person_education e set visibility = r.visibility, org_path = r.org_path
     from pool_range r where r.pool_id = e.origin;
   delete from public.person_education e
     where not exists (
       select from range_latest l where l.person_id = e.person_id and l.pool_id = e.origin
         and jsonb_typeof(l.parsed -> 'educations') = 'array'
         and jsonb_array_length(l.parsed -> 'educations') > 0);
   alter table public.person_education drop column origin;
   alter table public.person_education alter column visibility set not null;

   -- 面试记录归最初导入它的批次资料所在范围；没有批次资料的（如已入职员工）为全公司可见。
   alter table public.interview_process
     add column visibility text not null default 'public', add column org_path text;
   update public.interview_process ip set visibility = b.visibility, org_path = b.org_path
     from (select distinct on (person_id) person_id, visibility, org_path from public.profile_source
           where source_kind = 'recruiting_batch' order by person_id, seq) b
     where b.person_id = ip.person_id;
   alter table public.interview_process drop constraint interview_process_person_external;

   -- 待确认的导入任务
   alter table public.resume_import
     add column visibility text not null default 'public', add column org_path text;
   update public.resume_import t set visibility = r.visibility, org_path = r.org_path
     from pool_range r where r.pool_id = t.pool_id;

   alter table public.resume_import drop column pool_id;
   alter table public.profile_source drop column pool_id;
   drop table public.pool_member, public.talent_pool cascade;

   alter table public.profile_source
     add constraint profile_range check ((visibility is null and org_path is null)
       or (visibility = 'public' and org_path is null)
       or (visibility = 'org' and org_path is not null and btrim(org_path) <> '')),
     add constraint profile_origin_3 check (
       (source_kind = 'hris' and visibility is null and resume_file_id is null and parsed is null)
       or (source_kind = 'pdf_resume' and visibility is not null and resume_file_id is not null and parsed is not null and filename is not null)
       or (source_kind = 'recruiting_batch' and visibility is not null and resume_file_id is null and parsed is not null));
   alter table public.person_identity
     add constraint person_identity_range check ((visibility is null and org_path is null)
       or (visibility = 'public' and org_path is null)
       or (visibility = 'org' and org_path is not null and btrim(org_path) <> ''));
   alter table public.person_education
     add constraint person_education_range check ((visibility = 'public' and org_path is null)
       or (visibility = 'org' and org_path is not null and btrim(org_path) <> ''));
   alter table public.interview_process
     add constraint interview_process_range check ((visibility = 'public' and org_path is null)
       or (visibility = 'org' and org_path is not null and btrim(org_path) <> ''));
   alter table public.resume_import
     add constraint resume_import_range check ((visibility = 'public' and org_path is null)
       or (visibility = 'org' and org_path is not null and btrim(org_path) <> ''));
   create unique index person_identity_key on public.person_identity
     (kind, value, person_id, coalesce(visibility, ''), coalesce(org_path, ''));
   create unique index recruiting_batch_profile_per_range on public.profile_source
     (person_id, visibility, coalesce(org_path, '')) where source_kind = 'recruiting_batch';
   create unique index profile_original_per_range on public.profile_source
     (resume_file_id, person_id, visibility, coalesce(org_path, '')) where resume_file_id is not null;
   create index profile_versions on public.profile_source (person_id, visibility, org_path, captured_at);
   create unique index interview_process_person_external_range on public.interview_process
     (person_id, external_id, visibility, coalesce(org_path, ''));

   commit;
   ```

3. 将 `DATABASE_URL` 指向该副本运行 `bun run db:push`，重建视图和读取策略（无需应答提示）。四个按范围去重的唯一索引（`person_identity_key`、`recruiting_batch_profile_per_range`、`profile_original_per_range`、`interview_process_person_external_range`）用了表达式，之后每次 `db:push` 都会删除重建，属预期。然后重启应用安装 RLS 条件。

切换前确认以下核对查询：第 1–5 条全部为空或 0，第 6 条每个范围的最新资料数与旧库对应池去重后的人数一致，第 7 条最后一列为 0：

```sql
-- 1. 旧池表与列已移除（应为 0 行）
select table_name, column_name from information_schema.columns
  where table_schema = 'public' and (table_name in ('talent_pool', 'pool_member', 'visible_pool') or column_name in ('pool_id', 'origin'));
-- 2. 同一范围内没有重复资料（应为 0 行）
select person_id, visibility, org_path, resume_file_id, count(*) from profile_source where visibility is not null
  group by 1, 2, 3, 4 having count(*) > 1 and (bool_or(resume_file_id is not null) or count(*) filter (where source_kind = 'recruiting_batch') > 1);
-- 3. 身份与教育都有同范围的资料（应为 0）
select 'identity' as what, count(*) from person_identity i where not exists (select from profile_source s
  where s.person_id = i.person_id and s.visibility is not distinct from i.visibility and s.org_path is not distinct from i.org_path)
union all
select 'education', count(*) from person_education e where not exists (select from profile_source s
  where s.person_id = e.person_id and s.visibility = e.visibility and s.org_path is not distinct from e.org_path);
-- 4. 只有各范围最新一版挂着检索经历（应为 0）
select count(*) as stale_links from profile_experience pe join profile_source s on s.id = pe.profile_id
  where s.visibility is not null and exists (select from profile_source n where n.person_id = s.person_id
    and n.visibility = s.visibility and n.org_path is not distinct from s.org_path
    and (n.captured_at, n.seq) > (s.captured_at, s.seq));
-- 5. 没有孤立经历与说法（应为 0）
select (select count(*) from experience e where not exists (select from profile_experience pe where pe.experience_id = e.id)) as orphan_experiences,
       (select count(*) from phrase p where not exists (select from experience_phrase ep where ep.phrase_id = p.id)) as orphan_phrases;
-- 6. 联系方式随最新一版：各范围最新一版的联系方式条数
select visibility, org_path, count(*) as latest, count(*) filter (where exists (select from jsonb_each_text(coalesce(parsed -> 'contacts', '{}')) c where c.value <> '')) as with_contacts
  from (select distinct on (person_id, visibility, coalesce(org_path, '')) * from profile_source where visibility is not null
        order by person_id, visibility, coalesce(org_path, ''), captured_at desc, seq desc) l group by 1, 2 order by 1, 2;
-- 7. 面试记录的范围分布；指定组织的面试记录在该范围有资料（最后一列应为 0）
select visibility, org_path, count(*) as interviews, count(*) filter (where not exists (select from profile_source s
  where s.person_id = ip.person_id and s.visibility = ip.visibility and s.org_path is not distinct from ip.org_path)) as without_source
  from interview_process ip group by 1, 2 order by 1, 2;
-- 8. 带有人才池条件的历史搜索轮次（这些轮次的结果不能原样重跑）
select count(*) as turns_with_pool_filter from search_turn where spec::text like '%"pools"%';
```

再用管理员、两个不同组织的外部人才库账号和未开通外部人才库的账号分别打开外部人才库与候选人详情，确认仅指定组织可见的资料、面试记录、联系方式和教育只出现在对应组织的账号下。

其他影响：

- 历史搜索轮次不改写。第 8 条查出的轮次带人才池条件，回看时无法再执行，需要重新搜索；网址里旧的人才池参数会被忽略。
- `/pools` 下的旧链接全部失效，外部人才库在 `/candidates`。
- 账号的外部人才库权限沿用原值（关闭 / 只读 / 可维护）。
- 历史审计中的 `talent-remove` 记录现在显示为「删除外部资料」。

## 从 95937933 升级：独立抽取与对齐

暂停应用、解析调度以及外部领题和提交，在停写备份副本执行下列事务。保留正式表中已生效的短语和推断序列。旧影子表里的未发布结果需要重新领题。旧 `derived_identity` 无法还原两个提示词哈希，所以存量哈希留空，后续可用 `--refresh-extract`、`--refresh-align` 分批补齐。旧模型解析结果登记为语义版本 1，目录指纹以升级时的序列目录为准。旧无模型模式生成的原文索引仅登记短语内容哈希，两项版本保留为空。

旧库只记录汇总失败标记。升级时，带原文回退短语且标记失败的外部段登记为抽取失败，其余标记失败的段登记为对齐失败。两项同时失败的旧记录会保留抽取失败标记，可在核对后按需刷新对齐。原有解析请求作废，新请求使用单独的布尔失败标记。精确匹配的 `completion_cache` 仍可复用。

```sql
begin;

alter table public.experience
  add column extract_version integer,
  add column extract_prompt_hash text,
  add column extract_content_hash text,
  add column extract_failed boolean not null default false,
  add column align_version integer,
  add column align_prompt_hash text,
  add column align_catalog_hash text,
  add column align_failed boolean not null default false;

with catalog as (
  select encode(sha256(convert_to(coalesce(
    jsonb_agg(jsonb_build_array(seq_l1, seq_l2)
      order by seq_l1 collate "C", seq_l2 collate "C"), '[]'::jsonb
  )::text, 'UTF8')), 'hex') as hash
  from public.sequence_catalog
), phrases as (
  select ep.experience_id,
    md5(jsonb_agg(jsonb_build_array(ep.route, p.text, ep.engagement)
      order by ep.route collate "C", p.text collate "C")::text) as content_hash,
    bool_or(ep.route = 'description') as uses_description
  from public.experience_phrase ep
  join public.phrase p on p.id = ep.phrase_id
  group by ep.experience_id
)
update public.experience e
set extract_version = case when source.model_processed then 1 end,
    align_version = case when source.model_processed then 1 end,
    align_catalog_hash = case when source.model_processed then c.hash end,
    extract_content_hash = case when e.derived_identity is not null
      then coalesce(p.content_hash, md5('[]')) else p.content_hash end,
    extract_failed = e.unanswered and coalesce(p.uses_description, false),
    align_failed = e.unanswered and not coalesce(p.uses_description, false)
from (
  -- 基线版本无模型模式的 derived_identity，由原短语组装指纹计算。
  select id, derived_identity <> 'd2de53aae6808004a827648d37124e4e19b638b9d0173368695900827a1ab851'
    as model_processed
  from public.experience
) source cross join catalog c
left join phrases p on p.experience_id = source.id
where e.id = source.id;

update public.experience_verdict v
set content = md5(jsonb_build_array(e.content_key,
    coalesce(e.extract_content_hash, md5('[]')), e.seq_inferred_l1, e.seq_inferred_l2)::text)
from public.experience e
where v.content = e.content_key || coalesce(e.derived_identity, '');

delete from public.derive_request;
drop index public.derive_request_pending;
alter table public.derive_request
  drop constraint derive_request_one_result,
  drop column failed_version,
  add column failed boolean not null default false,
  add constraint derive_request_result_or_failure check (result is null or not failed);
create index derive_request_pending on public.derive_request (standard, id)
  where result is null and not failed;

drop table if exists public.experience_phrase_next;
drop table if exists public.experience_next;
delete from public.phrase p where not exists (
  select 1 from public.experience_phrase ep where ep.phrase_id = p.id
);

alter table public.experience
  drop constraint if exists experience_unanswered_derived,
  drop column unanswered,
  drop column derived_identity,
  add constraint experience_derive_versions_positive check (
    (extract_version is null or extract_version > 0)
    and (align_version is null or align_version > 0)
  );
commit;
```

将 `DATABASE_URL` 指向副本，执行 `bun run db:push` 并核对差异。本次沿用既有视图定义。切换前抽查短语证据、推断序列、已有判定和受限账号的可见范围。启用模型时，确认待办包含原先没有模型结果的经历。无模型模式只统计缺少短语索引的经历，不会重新写入已登记的短语或推断序列。

## 从 b092baa 升级：招聘批次与经历类型

在 PostgreSQL 17 副本中执行以下事务。存量经历默认赋予 `experience_type = 'work'`，重建 `content_key` 生成列并逐行校验键值未变化（若变化则自动回滚）：

```sql
begin;
create temporary table before_keys on commit drop as
  select id, content_key from public.experience;
drop policy if exists sourcing_list_private on public.sourcing_list;
drop policy if exists sourcing_member_private on public.sourcing_list_member;
drop view if exists catalog.person, catalog.experience, public.person_card;
alter table public.experience add column experience_type text not null default 'work';
alter table public.experience alter column content_key set expression as (
  md5(person_id || E'\x1f' || kind || E'\x1f' || unemployed::text || E'\x1f' || (start_date - date '1970-01-01')::text || E'\x1f' || coalesce((end_date - date '1970-01-01')::text, '') || E'\x1f' || company || E'\x1f' || department || E'\x1f' || department_path || E'\x1f' || coalesce(company_meta::text, '') || E'\x1f' || title || E'\x1f' || seq_l1 || E'\x1f' || seq_l2 || E'\x1f' || seq_l3 || E'\x1f' || level || E'\x1f' || description || case when experience_type = 'work' then '' else E'\x1f' || experience_type end)
);
do $$ begin
  if exists (select id, content_key from before_keys
             except select id, content_key from public.experience)
  then raise exception '存量经历内容键发生变化'; end if;
end $$;
commit;
```

将 `DATABASE_URL` 指向该停写副本并运行 `bun run db:push`（Drizzle Kit 可能跳过已有生成列表达式变更，因此上述 SQL 须先执行），随后启动新应用以重新安装 RLS 策略。在副本核对名片、教育与面试目录、受限账号清单可见范围及历史名单后再切换连接。

## 交接 pg-boss 解析与整理队列

从任务载荷尚无 `trigger` 字段的版本升级且启用了 pg-boss 时，先暂停旧应用接收新请求，待原工作进程消费完在途 `derive` / `review` 任务后再停应用备份。副本中以下查询应返回 0 行（若有残留，需回到旧应用消费完再重新备份）：

```sql
select name, state from pgboss.job
where state in ('created','retry','active')
  and (name in ('derive','review')
    or (name='__pgboss__send-it' and data->>'name' in ('derive','review')));
```

将 `DATABASE_URL` 指向停写副本，取消旧定时排班（新应用启动时会按当前配置重新注册）：

```bash
bun --no-env-file -e '
  import { PgBoss } from "pg-boss";
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schedule: false, supervise: false });
  await boss.start();
  try {
    await boss.unschedule("derive");
    await boss.unschedule("review");
  } finally {
    await boss.stop();
  }
'
```

## 审计日志升级：按人单行 → 按次批量

已启用统一 `person_id` 且 `audit_event` 仍为单列 `person_id` 时，在停写副本执行以下事务后再运行 `bun run db:push`（旧事件保留原编号、时间与人员；未记录来源的旧任务展示为“来源未记录”；员工单表旧库请改走下方专用导入步骤）：

```sql
begin;
alter table public.audit_event drop constraint if exists audit_object_source_v2;
alter table public.audit_event alter column person_id type text[]
  using case when person_id is not null then array[person_id] end;
alter table public.audit_event rename column person_id to person_ids;
commit;
```

若 `db:push` 提示为任务运行的请求编号添加唯一约束，选择保留现有数据。切换前在副本核对事件总数及按人检索的导出/服务访问明细。

## PDF 人才池补入资料版本序号（`profile_source.seq`）

适用于已有 `profile_source` 但缺少 `seq` 列的数据库。在停写副本执行以下事务，使存量资料沿用原有同刻排序，后续资料由数据库自增分配：

```sql
begin;
alter table public.profile_source add column seq integer;
with ordered as (
  select id, row_number() over (order by captured_at, id desc) as n
  from public.profile_source
)
update public.profile_source s set seq = o.n from ordered o where o.id = s.id;
alter table public.profile_source
  alter column seq set not null,
  alter column seq add generated always as identity;
select setval(pg_get_serial_sequence('public.profile_source', 'seq'),
              coalesce(max(seq), 1), count(*) > 0) from public.profile_source;
drop view catalog.person, catalog.experience, catalog.rating, catalog.status,
  public.scope_member, public.person_card, public.visible_employment,
  public.visible_pool, public.visible_profile, public.visible_segment cascade;
commit;
```

若需同时升级联系流水，先执行下一节的归档事务，再统一运行一次 `bun run db:push` 重建视图与策略。遇到 `profile_original_per_pool_person` 唯一约束提示时选择保留表数据（`No, add the constraint without truncating the table`）。重启应用后使用授权与受限账号分别核对可见性。

## 联系流水升级：按池隔离 → 按人共享

在停写副本先将旧表与序列位置归档至 `touch_archive`（保留 `pool_id` 便于核对，禁止应用读者角色访问；新记录编号承接旧序列最大值，包含已删除行占用过的编号）：

```sql
begin;
create schema if not exists touch_archive;
revoke all on schema touch_archive from public;
do $$ begin
  if to_regclass('public.pool_touch') is not null then
    create table touch_archive.history as table public.pool_touch;
    create table touch_archive.numbering as
      select greatest(max(id), pg_sequence_last_value(
        pg_get_serial_sequence('public.pool_touch','id')::regclass)) as last_id
      from public.pool_touch;
    drop table public.pool_touch;
  end if;
end $$;
drop view if exists catalog.person, public.person_card;
commit;
```

若旧库联系信息仍存在 `pool_member.touched_at` 与 `pool_member.notes` 列，改用以下事务替代上述归档（仅保留最后一次联系，作者记为 `null`）：

```sql
begin;
create schema if not exists touch_archive;
revoke all on schema touch_archive from public;
create table touch_archive.history as
  select row_number() over (order by pool_id,person_id)::int as id,
         pool_id,person_id,null::text as author_id,touched_at,coalesce(notes,'') as notes,now() as created_at
  from public.pool_member where touched_at is not null or btrim(notes) <> '';
create table touch_archive.numbering as select max(id) as last_id from touch_archive.history;
alter table public.pool_member drop column touched_at, drop column notes;
drop view if exists catalog.person, public.person_card;
commit;
```

执行 `bun run db:push`（遇到新增唯一约束提示选择保留数据），再运行幂等回填事务（行数或任意字段不一致时整批回滚）：

```sql
begin;
insert into public.person_touch(id,person_id,author_id,touched_at,notes,created_at)
  overriding system value
  select id,person_id,author_id,touched_at,notes,created_at from touch_archive.history
  on conflict(id) do nothing;
do $$ begin
  if (select count(*) from public.person_touch) <> (select count(*) from touch_archive.history)
     or exists(select id,person_id,author_id,touched_at,notes,created_at from touch_archive.history
               except select id,person_id,author_id,touched_at,notes,created_at from public.person_touch)
  then raise exception '联系记录回填不一致'; end if;
end $$;
select setval(pg_get_serial_sequence('public.person_touch','id'),coalesce(last_id,1),last_id is not null)
  from touch_archive.numbering;
commit;
```

重启应用后用授权与受限账号分别验证历史联系展示与名单筛选。

## 从员工单表旧版本升级

在独立数据库恢复原库备份（保留原库作回退点），停用应用与后台任务，将旧 `public` 与 `catalog` 分别重命名为 `employee_archive` 与 `catalog_archive`，新建空 `public` 并收回读者角色及 `PUBLIC` 对归档 schema 的访问权限。将 `DATABASE_URL` 指向该副本后依次执行：

```bash
bun run db:push
bun run db:import-employees employee_archive
```

导入脚本仅接受空目标，在单事务内迁移账号、搜索链、审计、词表、模型缓存与经历，保留段编号并转换人员键。旧经历判定缓存不导入，新版按需生成。核对人员、经历、审计条数及受限账号可见范围后再切换连接；迁移与新一轮 HRIS 同步相互独立。

## 统一人员编号库升级

在停写副本执行 `drop view if exists public.person_card cascade;` 后运行 `bun run db:push`，重建名片及依赖视图并建立每人唯一的 HRIS 资料索引（若上文版本序号升级已删视图，可合并为同一次 `db:push`）。

随后执行幂等查询转换命令，将历史保存的搜索条件中的旧关联列转为 `person_id`（员工单表归档导入已内置此步；新版已由 `bun run db:upgrade-specs` 接替）：

```bash
bun run db:upgrade-queries   # 旧版脚本；升级至 0007 后改用 bun run db:upgrade-specs
```

详情链接统一使用 `person_id`；按工号收藏的旧链接仅在当前账号有权查看该雇佣关系时可访问。

## 外部人才池模块权限升级

在停写副本删除包含旧权限逻辑的视图及依赖策略，再运行 `bun run db:push` 并重启应用（首次读取自动安装新 RLS 策略）。存量账号默认保留维护权限，上线后在账号页按需调整为只读或关闭：

```sql
drop view if exists public.scope_member, public.visible_pool, public.visible_profile,
  public.visible_segment, public.person_card, catalog.person, catalog.experience cascade;
```

## 个人寻访清单与联系目录升级

从已开通外部人才池模块的版本升级时，在停写备份副本执行 `bun run db:push`，确认新增 `sourcing_list`、`sourcing_list_member` 表、对应策略与 `catalog.touch` 视图（无需删除已有视图），核对差异后重启应用并验证清单私有性与联系备注检索权限。

## 团队协作升级（跟进人归属与共享寻访清单）

从具备招聘批次和面评、仍使用纯个人寻访清单的版本升级时，在停写副本先删除旧清单策略与待加列的名片视图：

```sql
begin;
drop policy if exists sourcing_list_private on public.sourcing_list;
drop policy if exists sourcing_member_private on public.sourcing_list_member;
drop view if exists catalog.person, public.person_card;
commit;
```

将 `DATABASE_URL` 指向该副本并运行 `bun run db:push`，新增 `person_owner` 表、`sourcing_list.visibility` / `org_path`（含约束 `sourcing_list_visibility_org_1`，存量默认私有）、`sourcing_list_member.stage` / `updated_by`（含约束 `sourcing_member_stage_valid_2`，存量默认 `待评估`），并重建 `public.person_card`、`catalog.person` 及对应读取策略（`person_owner_visible`、`sourcing_list_visible`、`sourcing_member_visible`）。

重启新应用安装全部 RLS 条件，切换前用全组织、受限组织、只读及纯内部账号分别验证跟进人保护期、转交、到期待办与共享清单隔离。

## 枚举值更名：求职意向「推进中 → 流程中」、清单阶段「已推进 → 已推荐」

若目标库存在旧约束 `person_touch_intent_valid`，须在 `bun run db:push` 建立新约束前，在停写副本先删旧约束并更新 `person_touch` 与待发布草稿 `resume_import.touch`：

```sql
begin;
alter table public.person_touch drop constraint if exists person_touch_intent_valid;
update public.person_touch set intent = '流程中' where intent = '推进中';
update public.resume_import set touch = jsonb_set(touch, '{intent}', '"流程中"')
  where touch->>'intent' = '推进中';
commit;
```

若目标库存在旧约束 `sourcing_member_stage_valid_1`，同样先删约束再更新 `sourcing_list_member.stage`：

```sql
begin;
alter table public.sourcing_list_member drop constraint if exists sourcing_member_stage_valid_1;
update public.sourcing_list_member set stage = '已推荐' where stage = '已推进';
commit;
```

随后运行 `bun run db:push` 建立新约束 `person_touch_intent_valid_1` 与 `sourcing_member_stage_valid_2`（遇到 `profile_original_per_pool_person` 提示选择保留表数据；名片与目录视图实时计算意向，无需重建）。切换前确认以下校验查询全部返回 0：

```sql
select (select count(*) from public.person_touch where intent = '推进中') as touch,
       (select count(*) from public.sourcing_list_member where stage = '已推进') as stage,
       (select count(*) from public.resume_import where touch->>'intent' = '推进中') as pending;
```

因 `search_turn` 不可变，升级不改写历史搜索记录；旧轮次中按「推进中」筛选的条件回看时不会命中，新搜索均使用「流程中」。
