-- 0008_primitives_hardening：收紧几处底层约定。
-- person_touch：登记日单独存一列；联系日一律取「填了的联系日期，没填就是登记日」，最近联系、排序、保护期与检索用同一口径。
-- operation_commit：幂等回执记下操作的指纹，同一个键换了操作就拒绝；升级前的回执没有记，留空串。
-- copilot_message：提议带上整批预检的指纹，升级前的提议没有，执行时重新预检；只存定稿，回复中的内容只在运行事件里，
--   升级时还标着回复中的消息已经没有进程在跑，改记为没有完成。
-- audit_event：除外部解析服务领取经历外，每条都要有入口；以前漏记的补成页面（没有账号的是命令行）。
--   命令行导入候选人记在负责的账号名下，入口是 system。
-- sourcing_list：可见范围改用与人员资料同一条组织归属规则，结果不变。

ALTER TABLE "person_touch" ADD COLUMN "recorded_day" date;
UPDATE "person_touch" SET "recorded_day" = "created_at"::date;
ALTER TABLE "person_touch"
	ALTER COLUMN "recorded_day" SET DEFAULT current_date,
	ALTER COLUMN "recorded_day" SET NOT NULL;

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
	left join (select t.person_id,(array_agg(t.intent order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc) filter(where t.intent is not null))[1] as intent,
	max(coalesce(t.touched_at, t.recorded_day)) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join (select t.person_id,t.author_id,
	max(least(coalesce(t.touched_at, t.recorded_day), t.recorded_day)) as last_touched_at,
	(array_agg(t.next_follow_up_at order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at,
	(array_agg(t.recorded_day order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc))[1] as recorded_day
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
	left join (select t.person_id,(array_agg(t.intent order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc) filter(where t.intent is not null))[1] as intent,
	max(coalesce(t.touched_at, t.recorded_day)) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join (select t.person_id,t.author_id,
	max(least(coalesce(t.touched_at, t.recorded_day), t.recorded_day)) as last_touched_at,
	(array_agg(t.next_follow_up_at order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at,
	(array_agg(t.recorded_day order by coalesce(t.touched_at, t.recorded_day) desc,t.created_at desc,t.id desc))[1] as recorded_day
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id,t.author_id) own on own.person_id=po.person_id and own.author_id=po.owner_id
	left join lateral(select e.company,e.title from experience e
		where e.source_id=s.id and s.source_kind<>'hris' and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true) card);

CREATE OR REPLACE VIEW {{catalog}}."touch" AS (select t.person_id, coalesce(t.touched_at, t.recorded_day) as touched_at, t.intent, t.next_follow_up_at, nullif(btrim(t.notes), '') as notes
 from person_touch t where t.person_id in (select src.person_id from profile_source src where src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))
	and not exists(select from person hired where hired.person_id=t.person_id and hired.is_employee));

ALTER TABLE "operation_commit" ADD COLUMN "ops_hash" text DEFAULT '' NOT NULL;
ALTER TABLE "operation_commit" ALTER COLUMN "ops_hash" DROP DEFAULT;

UPDATE "copilot_message" SET "proposal" = "proposal" || '{"digest":null}' WHERE "proposal" IS NOT NULL;
UPDATE "copilot_message" SET
	"status" = 'failed',
	"text" = coalesce(nullif(btrim("text"), ''), '连接已重置，这一轮未能完成，请重试'),
	"activities" = (select jsonb_agg(case when a ->> 'state' = 'running' then a || '{"state":"failed"}'::jsonb else a end) from jsonb_array_elements("activities") a),
	"searches" = (select jsonb_agg(case when s ->> 'status' = 'running' then s || '{"status":"failed"}'::jsonb else s end) from jsonb_array_elements("searches") s)
WHERE "status" = 'running';
DROP INDEX "copilot_message_one_running";
ALTER TABLE "copilot_message"
	DROP CONSTRAINT "copilot_message_status_1",
	ADD CONSTRAINT "copilot_message_status_2" CHECK ("copilot_message"."status" in ('done','stopped','failed'));

ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_actor_subject_v3";
UPDATE "audit_event" SET "channel" = case when "user_id" is null then 'system' else 'ui' end
WHERE "channel" IS NULL AND "action" <> 'derive-read';
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_actor_subject_v4" CHECK (
		("audit_event"."channel" is null) = ("audit_event"."action" = 'derive-read') and
		("audit_event"."channel" is null or "audit_event"."channel" in ('ui','copilot','mcp','system')) and
		case
			when "audit_event"."channel" is null then "audit_event"."user_id" is null
			when "audit_event"."channel" <> 'system' then "audit_event"."user_id" is not null
			when "audit_event"."user_id" is null then "audit_event"."action" in ('create-account','reset-password','grant-admin','revoke-admin','disable-account','enable-account','set-scope','create-token','revoke-token')
			else "audit_event"."action" in ('talent-add','talent-link') end and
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
				"audit_event"."text" is not null and "audit_event"."account_id" is null
			else false end);

ALTER POLICY "sourcing_list_visible" ON "sourcing_list" USING ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',sourcing,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and ("sourcing_list"."owner_id" = current_setting('talent.scope', true) or ("sourcing_list"."visibility" = 'org' and sourcing_list.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))));
