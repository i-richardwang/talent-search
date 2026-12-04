# 存量数据库升级手册

所有操作均须在**停写后的备份副本**上执行，验收通过后再切换应用连接。根据目标库当前结构按需执行对应章节。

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

导入脚本仅接受空目标，在单事务内迁移账号、搜索链、审计、词表、模型缓存与经历，保留段编号并转换人员键与既有判定的内容键。尚无匹配评分列的旧库保留是否符合的结论，评分留空。核对人员、经历、审计条数及受限账号可见范围后再切换连接；迁移与新一轮 HRIS 同步相互独立。

## 统一人员编号库升级

在停写副本执行 `drop view if exists public.person_card cascade;` 后运行 `bun run db:push`，重建名片及依赖视图并建立每人唯一的 HRIS 资料索引（若上文版本序号升级已删视图，可合并为同一次 `db:push`）。

随后执行幂等查询转换命令，将历史保存的搜索条件中的旧关联列转为 `person_id`（员工单表归档导入已内置此步）：

```bash
bun run db:upgrade-queries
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
