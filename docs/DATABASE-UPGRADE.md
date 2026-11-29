# 已有人才库升级

所有命令都在停写的备份副本上运行。按库中已有的数据结构选择以下步骤，在副本验收后切换连接。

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
