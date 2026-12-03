# 已有人才库升级

所有命令都在停写的备份副本上运行。按库中已有的数据结构选择以下步骤，在副本验收后切换连接。

## 从 b092baa 升级招聘批次与经历类型

在 PostgreSQL 17 副本执行下列事务。已有段取默认类型 `work`。事务重建生成列并逐段核对内容键，键值变化会使事务回滚。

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

将 `DATABASE_URL` 指向同一停写副本，执行 `bun run db:push`，建立新表、约束并重建名片与目录视图。Drizzle Kit 可能跳过已有生成列的表达式变更，上面的 SQL 需要先执行。启动新应用以重新安装清单成员读取策略。在副本核对名片、教育与面试目录、受限账号的清单可见范围和历史名单后，再切换连接并恢复写入。

## 交接解析和整理队列

从任务载荷没有 `trigger` 的版本升级、且已启用 pg-boss 时，先暂停旧应用接收新请求，让原工作进程处理完已入队的解析和整理，再停应用备份。以下查询在副本应返回零行。有结果时，由旧应用处理完后重新备份。

```sql
select name, state from pgboss.job
where state in ('created','retry','active')
  and (name in ('derive','review')
    or (name='__pgboss__send-it' and data->>'name' in ('derive','review')));
```

将当前终端的 `DATABASE_URL` 指向停写副本，撤下两个旧排班。新应用启动时会按当前来源重新登记。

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

## 将按人写入的审计升级为按次记录

已有统一人才编号、审计表仍含 `person_id` 时，在停写副本运行以下事务，再执行 `bun run db:push`。每条旧审计保留原事件编号、时刻、操作方和人员。来源未知的旧任务显示“来源未记录”。员工单表归档走后面的专用导入步骤。

```sql
begin;
alter table public.audit_event drop constraint if exists audit_object_source_v2;
alter table public.audit_event alter column person_id type text[]
  using case when person_id is not null then array[person_id] end;
alter table public.audit_event rename column person_id to person_ids;
commit;
```

在副本上核对升级前后的事件总数，按同一人才编号核对导出和服务访问明细后切换。历史数据缺少请求编号，仍一条一条显示。若推送提示为任务运行的请求编号添加唯一约束，选择保留表中数据。

## 已使用 PDF 人才池的数据库补入版本序号

此步骤适用于已有 `profile_source` 且尚无 `seq` 列的数据库。先停应用及作业，在备份副本执行下列事务。已有资料沿用原先的同刻排序，随后发布的资料由数据库分配序号。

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

按库中已有结构执行下一节适用的归档事务，空表同样保留已分配过的编号。随后运行一次 `bun run db:push` 重建视图与依赖的读取策略。遇到 `profile_original_per_pool_person` 的唯一约束提示，选择保留表数据（`No, add the constraint without truncating the table`）。重启应用后首次读取会装载 RLS 条件。切换连接前用授权账号与受限账号分别核对资料。

## 将按池登记的联系流水升级为按人共享

在停写副本上，先归档旧表的每一行和联系编号序列的位置。归档保留池号以便核对，新记录的编号接在旧序列之后，包括已经删除的记录占用过的编号。应用读取角色不能访问归档 schema。两个视图各自包含名片查询，均需重建。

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

如果旧库的接触信息仍在 `pool_member.touched_at` 和 `pool_member.notes`，用下面这段事务替代上面的归档步骤。此版本只记录最后一次联系，作者按未知保存。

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

执行 `bun run db:push`。如提示为已有表添加唯一约束，选择保留数据。随后运行以下事务。相同编号只写一次；任一旧字段或总数不一致，整笔回填回滚。停写期间可重复执行回填。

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

重启后用授权与受限账号分别检查同一人的历史及名单筛选，再开放写入。

## 从员工单表版本升级

在独立数据库恢复原库备份，保留原库作为回退点。停用副本上的应用和作业，先将旧 `public` 和 `catalog` 分别重命名为 `employee_archive`、`catalog_archive`，创建新的 `public`。归档 schema 仅部署角色可访问，撤回读者角色及 PUBLIC 的使用权限。让 `DATABASE_URL` 指向副本，依次执行：

```sh
bun run db:push
bun run db:import-employees employee_archive
```

导入只接受空目标，在一个事务内复制账号、搜索链、审计、词表、模型缓存和经历，保留段编号并转换人员键与既有判断的内容键。核对输出的人员、经历、审计条数与旧表一致，使用受限账号核对旧搜索与组织范围后再切换应用连接。迁移和新一轮 HRIS 同步是两个独立步骤。

## 已经使用统一人员编号的库

停写副本上先执行 `drop view if exists public.person_card cascade;`，再运行 `bun run db:push` 重建名片及依赖它的目录视图，同时建立每人唯一的 HRIS 资料索引。名片从最新一份可见简历的经历中按数据库日期选择最近岗位。已有资料沿用原编号。若前面的版本序号升级已删除视图，这些步骤共用一次 push。

运行 `bun run db:upgrade-queries` 转换已保存查询中的人员关联列。命令保留条件编号、命名参数和字面值，可以重复运行。员工单表归档导入已包含这一步。

详情链接使用 `person_id`。按工号收藏的链接，仅在当前账号有权查看该雇佣关系时可打开。

## 外部人才池模块权限

既有库升级时，停止应用与后台作业，在升级副本上移除包含旧权限查询的视图及依赖策略，再运行 `bun run db:push` 并重启。首次读取会安装 schema 中的 RLS 条件。保留原账号的维护能力，随后在账号页按需设为只读或关闭。

```sql
drop view if exists public.scope_member, public.visible_pool, public.visible_profile,
  public.visible_segment, public.person_card, catalog.person, catalog.experience cascade;
```

## 个人寻访清单与联系记录目录

从已开通外部人才池模块的版本升级时，停用应用及任务，备份数据库并验证可恢复性。在备份副本执行 `bun run db:push`，核对新增的 `sourcing_list`、`sourcing_list_member` 表及其约束、读取策略，以及 `catalog.touch` 视图。本次新增目录关系无需删除已有视图。确认差异后在目标库应用同一变更，重启应用以安装读者策略和目录授权。

用两个合成账号核对清单私有性，再分别以只读人才池账号和关闭外部池的账号检索联系备注，核对可见范围。

## 从已有个人寻访清单升级团队协作

已完成上文招聘批次与经历类型升级的副本可直接核对下列结构与权限。从具备招聘批次和面评、仍使用个人寻访清单的版本升级时，先停用应用与后台作业并备份数据库。在停写副本上先移除旧的清单读取策略及即将新增列的名片视图：

```sql
begin;
drop policy if exists sourcing_list_private on public.sourcing_list;
drop policy if exists sourcing_member_private on public.sourcing_list_member;
drop view if exists catalog.person, public.person_card;
commit;
```

将 `DATABASE_URL` 指向该停写副本，执行 `bun run db:push`，建立 `person_owner` 表与索引，为 `sourcing_list` 新增 `visibility` / `org_path`（已有清单默认 `private`、`null`）及约束 `sourcing_list_visibility_org_1`，为 `sourcing_list_member` 新增 `stage` / `updated_by`（已有成员默认 `待评估`、`updated_by` 留空且外键在账号删除时置空）及约束 `sourcing_member_stage_valid_2`，并重建 `public.person_card`（新增外部候选人的 `owner_id`、`owner_name` 和按当前数据库日期计算的 `owner_protected`）与 `catalog.person` 视图及新读取策略（`person_owner_visible`、`sourcing_list_visible`、`sourcing_member_visible`）。

重启新应用以通过 `db/snapshot.ts` 安装全部行级安全策略条件。切换连接前，使用全组织维护账号、受限组织账号、只读账号与纯内部账号分别核对：跟进人展示、14 天活跃保护期与转交边界、转交前后两位负责人的到期待办，以及组织共享清单的成员权限过滤、条件标签透出与私有搜索链隔离。

## 求职意向「推进中」改为「流程中」，清单阶段「已推进」改为「已推荐」

建有约束 `person_touch_intent_valid` 的库，联系记录里还是旧的意向取值，要在 `db:push` 建新约束之前改掉；按上文某一节升级时，下面的事务放在那一节的 `bun run db:push` 之前执行。停用应用与后台作业，备份数据库并验证可恢复性。在停写副本执行下列事务：先删旧约束，再把联系记录的意向改成新值。还没发布的导入在 `resume_import.touch` 里带着上传时填写的联系记录，发布时才写进联系记录，同样改掉。

```sql
begin;
alter table public.person_touch drop constraint if exists person_touch_intent_valid;
update public.person_touch set intent = '流程中' where intent = '推进中';
update public.resume_import set touch = jsonb_set(touch, '{intent}', '"流程中"')
  where touch->>'intent' = '推进中';
commit;
```

已完成团队协作升级、建有约束 `sourcing_member_stage_valid_1` 的库，清单成员的阶段同样先删约束再改值：

```sql
begin;
alter table public.sourcing_list_member drop constraint if exists sourcing_member_stage_valid_1;
update public.sourcing_list_member set stage = '已推荐' where stage = '已推进';
commit;
```

将 `DATABASE_URL` 指向该停写副本，执行 `bun run db:push`，建立约束 `person_touch_intent_valid_1` 与 `sourcing_member_stage_valid_2`；遇到 `profile_original_per_pool_person` 的唯一约束提示，选择保留表数据（`No, add the constraint without truncating the table`）。名片和目录视图读取时按联系记录现算求职意向，不需要重建。切换连接前在副本核对旧值已经没有了，下面的查询应返回三个 0：

```sql
select (select count(*) from public.person_touch where intent = '推进中') as touch,
       (select count(*) from public.sourcing_list_member where stage = '已推进') as stage,
       (select count(*) from public.resume_import where touch->>'intent' = '推进中') as pending;
```

查询记录不可变，升级不改写 `search_turn`。AI 以前写下的条件里如果按「推进中」找求职意向，回看那一轮时这一条找不到人；新的搜索按「流程中」写，不受影响。
