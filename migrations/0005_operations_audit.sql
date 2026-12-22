-- 0005_operations_audit：写操作的预检与执行合成一个事务函数，审计随业务事务一起落库。
-- 审计：记下操作经由的入口与令牌；单份资源的查看按（账号、动作、资源、日期）只留一条，预取与刷新不重复记；
--   命令行改账号没有登录账号，记成 system。
-- operation_commit：带幂等键的一批写操作的回执，重复提交直接返回。
-- search_turn：加行级安全，只读角色只读得到发起人自己的搜索；清单自带关联搜索的条件摘要，协作者不再读创建人的搜索记录。
-- person_card：最近联系日只认填了联系日期的记录；保护期只按当前跟进人自己的联系与约定计算，
--   联系日与约定的下次跟进日都以登记那天为限（联系后 14 天、约定最多到登记后 30 天）。

ALTER TABLE "audit_event"
	ADD COLUMN "channel" text,
	ADD COLUMN "token_id" text,
	ADD COLUMN "resource_type" text,
	ADD COLUMN "resource_id" text,
	ADD COLUMN "access_day" date;

ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_token_id_api_token_id_fk"
	FOREIGN KEY ("token_id") REFERENCES "api_token"("id") ON DELETE set null ON UPDATE no action;

-- 存量的批量维护记录没有入口：摘要以令牌前缀开头的是外部令牌，其余都是页面上确认的
UPDATE "audit_event" SET "channel" = CASE WHEN "text" LIKE '经访问令牌 %' THEN 'mcp' ELSE 'ui' END
WHERE "action" = 'workspace-op';

ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_actor_subject_v2";
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_actor_subject_v3" CHECK (
		("audit_event"."channel" is null or "audit_event"."channel" in ('ui','copilot','mcp','system')) and
		("audit_event"."channel" is distinct from 'system' or "audit_event"."action" in ('create-account','reset-password','grant-admin','revoke-admin','disable-account','enable-account','set-scope','create-token','revoke-token')) and
		("audit_event"."user_id" is null) = ("audit_event"."action" = 'derive-read' or coalesce("audit_event"."channel" = 'system', false)) and
		("audit_event"."resource_type" is null) = ("audit_event"."resource_id" is null) and
		("audit_event"."resource_type" is null) = ("audit_event"."access_day" is null) and
		("audit_event"."person_ids" is null or (cardinality("audit_event"."person_ids") > 0 and array_position("audit_event"."person_ids", null) is null)) and
		case
			when "audit_event"."resource_type" is not null then
				"audit_event"."action" in ('view','resume-preview','resume-download') and
				"audit_event"."resource_type" in ('person','resume-file','pending-resume') and
				"audit_event"."text" is null and "audit_event"."account_id" is null and
				("audit_event"."person_ids" is not null or "audit_event"."resource_type" = 'pending-resume')
			when "audit_event"."action" in ('view','resume-preview','resume-download','derive-read','export','talent-add','talent-link','talent-remove') then
				"audit_event"."person_ids" is not null and "audit_event"."text" is null and "audit_event"."account_id" is null
			when "audit_event"."action" = 'search' then "audit_event"."text" is not null and "audit_event"."person_ids" is null and "audit_event"."account_id" is null
			when "audit_event"."action" in ('create-account','reset-password','grant-admin','revoke-admin','disable-account','enable-account','set-scope','create-token','revoke-token') then
				"audit_event"."account_id" is not null and "audit_event"."person_ids" is null
			when "audit_event"."action" in ('request-derive','request-review','enable-derive-schedule','disable-derive-schedule')
				then num_nonnulls("audit_event"."text", "audit_event"."person_ids", "audit_event"."account_id") = 0
			when "audit_event"."action" = 'workspace-op' then
				"audit_event"."text" is not null and "audit_event"."account_id" is null and "audit_event"."channel" is not null
			else false end);

DROP INDEX "audit_event_operations";
CREATE INDEX "audit_event_operations_1" ON "audit_event" USING btree ("id") WHERE "audit_event"."user_id" is not null or "audit_event"."channel" = 'system';
CREATE UNIQUE INDEX "audit_event_view_idempotent" ON "audit_event" USING btree ("user_id","action","resource_type","resource_id","access_day")
	WHERE "audit_event"."user_id" is not null and "audit_event"."resource_id" is not null and "audit_event"."access_day" is not null;

CREATE TABLE "operation_commit" (
	"idempotency_key" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"receipts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "operation_commit" ADD CONSTRAINT "operation_commit_actor_id_auth_user_id_fk"
	FOREIGN KEY ("actor_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "operation_commit" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "operation_commit_private" ON "operation_commit" AS PERMISSIVE FOR SELECT TO public USING ("operation_commit"."actor_id" = current_setting('talent.scope', true));

ALTER TABLE "search_turn" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "search_turn_private" ON "search_turn" AS PERMISSIVE FOR SELECT TO public USING (current_setting('talent.scope', true) = '*' or "search_turn"."owner_id" = current_setting('talent.scope', true));

ALTER TABLE "sourcing_list" ADD COLUMN "search_summary" text DEFAULT '' NOT NULL;

-- 摘要取关联搜索最新一轮里启用的条件；关键词表单的条件名要由代码生成，先记成通用说法，创建人下次改清单时补上
UPDATE "sourcing_list" l SET "search_summary" = coalesce(nullif(linked.labels, ''), '搜索条件')
FROM (
	SELECT owned.id, (
		SELECT string_agg(CASE c ->> 'mode'
				WHEN 'boost' THEN (c ->> 'label') || '（加分）'
				WHEN 'exclude' THEN (c ->> 'label') || '（排除）'
				ELSE c ->> 'label' END, '、' ORDER BY at)
		FROM jsonb_array_elements(CASE WHEN jsonb_typeof(latest.spec -> 'query' -> 'conditions') = 'array'
			THEN latest.spec -> 'query' -> 'conditions' ELSE '[]'::jsonb END) WITH ORDINALITY AS listed(c, at)
		WHERE (c ->> 'off') IS DISTINCT FROM 'true' AND coalesce(c ->> 'label', '') <> ''
	) AS labels
	FROM "sourcing_list" owned
	LEFT JOIN LATERAL (
		SELECT t.spec FROM "search_turn" t
		WHERE t.root_turn_id = owned.search_root_id AND t.owner_id = owned.owner_id AND t.spec IS NOT NULL
		ORDER BY t.created_at DESC, t.id DESC LIMIT 1
	) latest ON true
	WHERE owned.search_root_id IS NOT NULL
) linked
WHERE linked.id = l.id;

CREATE OR REPLACE VIEW "person_card" AS (with shown as (select distinct on (src.person_id) src.id,src.person_id,src.source_kind,src.org_path,
		src.name,src.education_level,src.education_rank,src.school,src.major,src.graduation_year,src.school_tier,src.overseas_educated,src.recruitment
	from profile_source src where src.active and ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))
	order by src.person_id,(src.source_kind='hris') desc,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when p.is_employee then '在职员工' else '外部候选人' end as talent_type,
	case when p.is_employee then '' else coalesce(touch.intent,case when touch.person_id is null then '未触达' else '已联系未明确' end) end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
		and greatest(greatest(po.assigned_at::date, own.last_touched_at) + 14,
			case when own.next_follow_up_at is not null
				then least(own.next_follow_up_at, own.recorded_day + 30) end) >= current_date
		then exists(select from profile_source ext where ext.person_id=po.person_id and ext.source_kind<>'hris'
		and (ext.visibility='public' or (ext.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(ext.org_path || '>', granted.org_path || '>')))))
		and not exists(select from person hired where hired.person_id=po.person_id and hired.is_employee)
		else false end as owner_protected,
	coalesce(j.company,'') as recent_company,coalesce(j.title,'') as recent_title,
	s.name,s.education_level,s.education_rank,s.school,s.major,s.graduation_year,s.school_tier,s.overseas_educated,s.recruitment,
	coalesce(h.cur_dept,'') as cur_dept,case when h.person_id is null then '' else s.org_path end as cur_dept_path,coalesce(h.cur_title,'') as cur_title,
	coalesce(h.cur_seq_l1,'') as cur_seq_l1,coalesce(h.cur_seq_l2,'') as cur_seq_l2,coalesce(h.cur_seq_l3,'') as cur_seq_l3,
	coalesce(h.cur_level,'') as cur_level,coalesce(h.cur_level_band,'') as cur_level_band,h.cur_level_rank,h.hire_date
	from shown s join person p on p.person_id=s.person_id
	left join employment h on h.source_id=s.id
	left join person_owner po on (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and not p.is_employee and po.person_id=p.person_id
	left join auth_user u on u.id=po.owner_id
	left join (select t.person_id,(array_agg(t.intent order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc) filter(where t.intent is not null))[1] as intent,
	max(t.touched_at) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join (select t.person_id,t.author_id,
	max(least(t.touched_at,(t.created_at at time zone 'UTC')::date)) filter(where t.touched_at is not null) as last_touched_at,
	(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at,
	(array_agg((t.created_at at time zone 'UTC')::date order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as recorded_day
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id,t.author_id) own on own.person_id=po.person_id and own.author_id=po.owner_id
	left join lateral(select e.company,e.title from experience e
		where e.source_id=s.id and s.source_kind<>'hris' and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true);

CREATE OR REPLACE VIEW {{catalog}}."person" AS (select person_id,talent_type,nullif(touch_intent,'') as touch_intent,last_touched_at,next_follow_up_at,
		nullif(cur_level_band, '') as level_band, cur_level_rank as level_rank,
		nullif(education_level, '') as education, education_rank,
		nullif(school, '') as school, nullif(major, '') as major, graduation_year,
		nullif(school_tier, '') as school_tier,
		case overseas_educated when true then '是' when false then '否' end as overseas,
		nullif(recruitment, '') as recruitment, hire_date,
		nullif(cur_dept, '') as cur_dept, nullif(cur_seq_l1, '') as cur_seq_l1,
		nullif(cur_seq_l2, '') as cur_seq_l2, nullif(cur_seq_l3, '') as cur_seq_l3
	from (with shown as (select distinct on (src.person_id) src.id,src.person_id,src.source_kind,src.org_path,
		src.name,src.education_level,src.education_rank,src.school,src.major,src.graduation_year,src.school_tier,src.overseas_educated,src.recruitment
	from profile_source src where src.active and ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))
	order by src.person_id,(src.source_kind='hris') desc,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when p.is_employee then '在职员工' else '外部候选人' end as talent_type,
	case when p.is_employee then '' else coalesce(touch.intent,case when touch.person_id is null then '未触达' else '已联系未明确' end) end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
		and greatest(greatest(po.assigned_at::date, own.last_touched_at) + 14,
			case when own.next_follow_up_at is not null
				then least(own.next_follow_up_at, own.recorded_day + 30) end) >= current_date
		then exists(select from profile_source ext where ext.person_id=po.person_id and ext.source_kind<>'hris'
		and (ext.visibility='public' or (ext.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(ext.org_path || '>', granted.org_path || '>')))))
		and not exists(select from person hired where hired.person_id=po.person_id and hired.is_employee)
		else false end as owner_protected,
	coalesce(j.company,'') as recent_company,coalesce(j.title,'') as recent_title,
	s.name,s.education_level,s.education_rank,s.school,s.major,s.graduation_year,s.school_tier,s.overseas_educated,s.recruitment,
	coalesce(h.cur_dept,'') as cur_dept,case when h.person_id is null then '' else s.org_path end as cur_dept_path,coalesce(h.cur_title,'') as cur_title,
	coalesce(h.cur_seq_l1,'') as cur_seq_l1,coalesce(h.cur_seq_l2,'') as cur_seq_l2,coalesce(h.cur_seq_l3,'') as cur_seq_l3,
	coalesce(h.cur_level,'') as cur_level,coalesce(h.cur_level_band,'') as cur_level_band,h.cur_level_rank,h.hire_date
	from shown s join person p on p.person_id=s.person_id
	left join employment h on h.source_id=s.id
	left join person_owner po on (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and not p.is_employee and po.person_id=p.person_id
	left join auth_user u on u.id=po.owner_id
	left join (select t.person_id,(array_agg(t.intent order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc) filter(where t.intent is not null))[1] as intent,
	max(t.touched_at) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join (select t.person_id,t.author_id,
	max(least(t.touched_at,(t.created_at at time zone 'UTC')::date)) filter(where t.touched_at is not null) as last_touched_at,
	(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at,
	(array_agg((t.created_at at time zone 'UTC')::date order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as recorded_day
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id,t.author_id) own on own.person_id=po.person_id and own.author_id=po.owner_id
	left join lateral(select e.company,e.title from experience e
		where e.source_id=s.id and s.source_kind<>'hris' and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true) card);
