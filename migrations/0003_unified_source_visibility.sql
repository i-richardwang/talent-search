-- 0003_unified_source_visibility：人事同步、PDF 简历与招聘批次成为地位相同的资料（profile_source），
-- 档案与可见范围只存在资料上，经历、教育、身份、面试与任职各归一份资料，随它可见、随它删除。
-- 存量数据原样迁入：多份资料共用的经历按资料各存一行，解析结果一并带过去。

-- 依赖旧结构的读取策略与视图先拆掉，文件末尾按新结构重建

DROP POLICY "employee_record_in_scope" ON "employee_record";
DROP POLICY "employment_scope" ON "employment";
DROP POLICY "experience_in_scope" ON "experience";
DROP POLICY "interview_process_visible" ON "interview_process";
DROP POLICY "person_canonical_hr" ON "person";
DROP POLICY "person_education_source" ON "person_education";
DROP POLICY "identity_source" ON "person_identity";
DROP POLICY "person_owner_visible" ON "person_owner";
DROP POLICY "person_touch_visible" ON "person_touch";
DROP POLICY "origin_scope" ON "profile_experience";
DROP POLICY "profile_scope" ON "profile_source";
DROP POLICY "sourcing_member_visible" ON "sourcing_list_member";

DROP VIEW {{catalog}}."education", {{catalog}}."experience", {{catalog}}."interview", {{catalog}}."interview_round",
	{{catalog}}."person", {{catalog}}."rating", {{catalog}}."status", {{catalog}}."touch";
DROP VIEW "person_card", "scope_member", "visible_segment", "visible_profile", "visible_employment";

-- 人：只留身份锚点与全公司口径的在职标记

ALTER TABLE "person" ADD COLUMN "is_employee" boolean DEFAULT false NOT NULL;

UPDATE "person" p SET "is_employee" = true WHERE EXISTS (SELECT FROM "employment" e WHERE e.person_id = p.person_id);

-- 资料：补上规整的档案列、生效标记与批次键

ALTER TABLE "profile_source" DROP CONSTRAINT "profile_range";
ALTER TABLE "profile_source" DROP CONSTRAINT "profile_origin_3";
DROP INDEX "recruiting_batch_profile_per_range";

ALTER TABLE "profile_source"
	ADD COLUMN "active" boolean,
	ADD COLUMN "batch_key" text,
	ADD COLUMN "captured_day" date,
	ADD COLUMN "name" text,
	ADD COLUMN "education_level" text DEFAULT '' NOT NULL,
	ADD COLUMN "education_rank" integer,
	ADD COLUMN "school" text DEFAULT '' NOT NULL,
	ADD COLUMN "major" text DEFAULT '' NOT NULL,
	ADD COLUMN "graduation_year" integer,
	ADD COLUMN "school_tier" text DEFAULT '' NOT NULL,
	ADD COLUMN "overseas_educated" boolean,
	ADD COLUMN "contacts" jsonb;

-- 在职却没有人事资料的人补一份，任职信息才有归属
INSERT INTO "profile_source" ("person_id", "source_kind")
SELECT e.person_id, 'hris' FROM "employment" e
WHERE NOT EXISTS (SELECT FROM "profile_source" f WHERE f.person_id = e.person_id AND f.source_kind = 'hris');

-- 人事资料：档案取自 person，可见范围即任职组织
UPDATE "profile_source" f SET
	"visibility" = 'org',
	"org_path" = coalesce(e.cur_dept_path, ''),
	"active" = true,
	"captured_day" = (f.captured_at AT TIME ZONE 'UTC')::date,
	"name" = p.name,
	"education_level" = p.education_level,
	"education_rank" = p.education_rank,
	"school" = p.school,
	"major" = p.major,
	"graduation_year" = p.graduation_year,
	"school_tier" = p.school_tier,
	"overseas_educated" = p.overseas_educated,
	"recruitment" = coalesce(e.recruitment, '')
FROM "person" p LEFT JOIN "employment" e ON e.person_id = p.person_id
WHERE f.source_kind = 'hris' AND p.person_id = f.person_id;

-- 外部资料：档案取自结构化原文；PDF 的采集日是登记时的 UTC 日，招聘批次按写入时的会话时区还原
UPDATE "profile_source" f SET
	"captured_day" = CASE f.source_kind WHEN 'recruiting_batch' THEN f.captured_at::date
		ELSE (f.captured_at AT TIME ZONE 'UTC')::date END,
	"name" = coalesce(f.parsed->>'name', ''),
	"education_level" = CASE WHEN array_position(array['高中及以下','大专','本科','硕士','博士'], f.parsed->>'education') IS NULL
		THEN '' ELSE f.parsed->>'education' END,
	"education_rank" = array_position(array['高中及以下','大专','本科','硕士','博士'], f.parsed->>'education'),
	"school" = coalesce(f.parsed->>'school', ''),
	"major" = coalesce(f.parsed->>'major', ''),
	"graduation_year" = CASE WHEN (f.parsed->>'graduationYear') ~ '^[0-9]{4}$' THEN
		CASE WHEN (f.parsed->>'graduationYear')::int BETWEEN 1950 AND 2100 THEN (f.parsed->>'graduationYear')::int END END,
	"school_tier" = coalesce(f.parsed->>'schoolTier', ''),
	"overseas_educated" = CASE f.parsed->>'overseas' WHEN 'true' THEN true WHEN 'false' THEN false END,
	"recruitment" = coalesce(nullif(f.recruitment, ''), f.parsed->>'recruitment', ''),
	"contacts" = jsonb_build_object(
		'phone', coalesce(f.parsed#>>'{contacts,phone}', ''),
		'email', coalesce(f.parsed#>>'{contacts,email}', ''),
		'wechat', coalesce(f.parsed#>>'{contacts,wechat}', '')),
	"active" = f.id = (
		SELECT l.id FROM "profile_source" l
		WHERE l.person_id = f.person_id AND l.source_kind <> 'hris'
			AND l.visibility = f.visibility AND l.org_path IS NOT DISTINCT FROM f.org_path
		ORDER BY l.captured_at DESC, l.seq DESC LIMIT 1)
WHERE f.source_kind <> 'hris';

-- 此前每人每个可见范围只有一份批次资料；批次键取该范围登记的候选人编号，同一编号再次导入仍更新这一份
UPDATE "profile_source" f SET "batch_key" = coalesce(
	(SELECT min(i.value) FROM "person_identity" i
		WHERE i.person_id = f.person_id AND i.kind = 'candidate_id'
			AND i.visibility = f.visibility AND i.org_path IS NOT DISTINCT FROM f.org_path),
	'legacy:' || f.id)
WHERE f.source_kind = 'recruiting_batch';

ALTER TABLE "profile_source"
	ALTER COLUMN "visibility" SET NOT NULL,
	ALTER COLUMN "active" SET NOT NULL,
	ALTER COLUMN "captured_day" SET NOT NULL,
	ALTER COLUMN "name" SET NOT NULL;

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_range_1" CHECK (case when "profile_source"."source_kind"='hris' then "profile_source"."visibility"='org' and "profile_source"."org_path" is not null else ("profile_source"."visibility"='public' and "profile_source"."org_path" is null) or
	("profile_source"."visibility"='org' and "profile_source"."org_path" is not null and btrim("profile_source"."org_path")<>'') end);

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_origin_4" CHECK (("profile_source"."source_kind"='hris' and "profile_source"."active" and "profile_source"."resume_file_id" is null and "profile_source"."batch_key" is null and "profile_source"."parsed" is null and "profile_source"."contacts" is null) or
	("profile_source"."source_kind"='pdf_resume' and "profile_source"."resume_file_id" is not null and "profile_source"."batch_key" is null and "profile_source"."parsed" is not null and "profile_source"."contacts" is not null and "profile_source"."filename" is not null) or
	("profile_source"."source_kind"='recruiting_batch' and "profile_source"."resume_file_id" is null and "profile_source"."batch_key" is not null and "profile_source"."parsed" is not null and "profile_source"."contacts" is not null));

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_education_ranked" CHECK (("profile_source"."education_level"='')=("profile_source"."education_rank" is null));

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_graduation_year_valid" CHECK ("profile_source"."graduation_year" is null or "profile_source"."graduation_year" between 1950 and 2100);

CREATE UNIQUE INDEX "recruiting_batch_per_key" ON "profile_source" USING btree ("person_id","visibility",coalesce("org_path", ''),"batch_key") WHERE "profile_source"."source_kind"='recruiting_batch';

CREATE UNIQUE INDEX "active_external_per_range" ON "profile_source" USING btree ("person_id","visibility",coalesce("org_path", '')) WHERE "profile_source"."active" and "profile_source"."source_kind"<>'hris';

-- 任职：归到人事资料，任职组织与招聘渠道已在资料上

ALTER TABLE "employment" ADD COLUMN "source_id" text;

UPDATE "employment" e SET "source_id" = f.id FROM "profile_source" f WHERE f.person_id = e.person_id AND f.source_kind = 'hris';

ALTER TABLE "employment" ALTER COLUMN "source_id" SET NOT NULL;
ALTER TABLE "employment" DROP CONSTRAINT "employment_person_id_person_person_id_fk";
ALTER TABLE "employment" DROP COLUMN "cur_dept_path", DROP COLUMN "recruitment";
ALTER TABLE "employment" ADD CONSTRAINT "employment_source_id_unique" UNIQUE("source_id");
ALTER TABLE "employment" ADD CONSTRAINT "employment_source" FOREIGN KEY ("source_id","person_id") REFERENCES "profile_source"("id","person_id") ON DELETE cascade ON UPDATE no action;

-- 身份：工号与人事联系方式归人事资料，候选人编号归批次资料，外部联系方式归该范围生效的那一份

DROP INDEX "person_identity_key";
ALTER TABLE "person_identity" DROP CONSTRAINT "person_identity_range";
ALTER TABLE "person_identity" DROP CONSTRAINT "person_identity_person_id_person_person_id_fk";
ALTER TABLE "person_identity" ADD COLUMN "source_id" text;

UPDATE "person_identity" i SET "source_id" = f.id FROM "profile_source" f
WHERE f.person_id = i.person_id AND CASE
	WHEN i.visibility IS NULL THEN f.source_kind = 'hris'
	WHEN i.kind = 'candidate_id' THEN f.source_kind = 'recruiting_batch'
		AND f.visibility = i.visibility AND f.org_path IS NOT DISTINCT FROM i.org_path
	ELSE f.source_kind <> 'hris' AND f.active
		AND f.visibility = i.visibility AND f.org_path IS NOT DISTINCT FROM i.org_path END;

-- 没有资料可归的身份（已离职者留下的工号等）此前就不随任何资料可见
DELETE FROM "person_identity" WHERE "source_id" IS NULL;

ALTER TABLE "person_identity" ALTER COLUMN "source_id" SET NOT NULL;
ALTER TABLE "person_identity" DROP COLUMN "visibility", DROP COLUMN "org_path";
ALTER TABLE "person_identity" ADD CONSTRAINT "person_identity_source" FOREIGN KEY ("source_id","person_id") REFERENCES "profile_source"("id","person_id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "person_identity_key" ON "person_identity" USING btree ("kind","value","source_id");
CREATE INDEX "identity_of_source" ON "person_identity" USING btree ("source_id");

-- 教育：归该范围生效的那一份资料

ALTER TABLE "person_education" DROP CONSTRAINT "person_education_range";
ALTER TABLE "person_education" DROP CONSTRAINT "person_education_person_id_person_person_id_fk";
ALTER TABLE "person_education" ADD COLUMN "source_id" text;

UPDATE "person_education" ed SET "source_id" = f.id FROM "profile_source" f
WHERE f.person_id = ed.person_id AND f.source_kind <> 'hris' AND f.active
	AND f.visibility = ed.visibility AND f.org_path IS NOT DISTINCT FROM ed.org_path;

DELETE FROM "person_education" WHERE "source_id" IS NULL;

ALTER TABLE "person_education" ALTER COLUMN "source_id" SET NOT NULL;
ALTER TABLE "person_education" DROP COLUMN "visibility", DROP COLUMN "org_path";
ALTER TABLE "person_education" ADD CONSTRAINT "person_education_source" FOREIGN KEY ("source_id","person_id") REFERENCES "profile_source"("id","person_id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "person_education_of_source" ON "person_education" USING btree ("source_id");

-- 经历：每行只归一份资料。原行留给最早登记的那份，其余资料各得一份副本，说法与解析状态一并带过去

ALTER TABLE "experience" DROP CONSTRAINT "experience_content_key_unique";
ALTER TABLE "experience" DROP CONSTRAINT "experience_person_id_person_person_id_fk";
ALTER TABLE "experience" ADD COLUMN "source_id" text;

UPDATE "experience" e SET "source_id" = first.profile_id
FROM (
	SELECT DISTINCT ON (pe.experience_id) pe.experience_id, pe.profile_id
	FROM "profile_experience" pe JOIN "profile_source" f ON f.id = pe.profile_id
	ORDER BY pe.experience_id, f.seq
) first
WHERE first.experience_id = e.id;

CREATE TEMP TABLE "experience_copy" ON COMMIT DROP AS
SELECT pe.experience_id AS origin, pe.profile_id AS source_id,
	nextval(pg_get_serial_sequence('experience', 'id'))::int AS id
FROM "profile_experience" pe JOIN "experience" e ON e.id = pe.experience_id
WHERE pe.profile_id <> e.source_id;

INSERT INTO "experience" (
	"id", "source_id", "person_id", "kind", "experience_type", "unemployed", "start_date", "end_date", "company",
	"department", "department_path", "company_meta", "title", "seq_l1", "seq_l2", "seq_l3", "seq_inferred_l1",
	"seq_inferred_l2", "level", "description", "months", "extract_version", "extract_prompt_hash",
	"extract_content_hash", "extract_failed", "align_version", "align_prompt_hash", "align_catalog_hash", "align_failed")
OVERRIDING SYSTEM VALUE
SELECT c.id, c.source_id, e.person_id, e.kind, e.experience_type, e.unemployed, e.start_date, e.end_date, e.company,
	e.department, e.department_path, e.company_meta, e.title, e.seq_l1, e.seq_l2, e.seq_l3, e.seq_inferred_l1,
	e.seq_inferred_l2, e.level, e.description, e.months, e.extract_version, e.extract_prompt_hash,
	e.extract_content_hash, e.extract_failed, e.align_version, e.align_prompt_hash, e.align_catalog_hash, e.align_failed
FROM "experience_copy" c JOIN "experience" e ON e.id = c.origin;

INSERT INTO "experience_phrase" ("experience_id", "route", "phrase_id", "engagement")
SELECT c.id, ep.route, ep.phrase_id, ep.engagement
FROM "experience_copy" c JOIN "experience_phrase" ep ON ep.experience_id = c.origin;

DROP TABLE "experience_copy";

-- 不挂在任何资料下的经历此前由每次同步与换版清掉，对谁都不可见
DELETE FROM "experience" WHERE "source_id" IS NULL;

DROP TABLE "profile_experience";

ALTER TABLE "experience" ALTER COLUMN "source_id" SET NOT NULL;
ALTER TABLE "experience" DROP CONSTRAINT "segment_person_identity";
ALTER TABLE "experience" ADD CONSTRAINT "experience_source_content" UNIQUE("source_id","content_key");
ALTER TABLE "experience" ADD CONSTRAINT "experience_source" FOREIGN KEY ("source_id","person_id") REFERENCES "profile_source"("id","person_id") ON DELETE cascade ON UPDATE no action;

-- 面试：归同一可见范围里带它进来的批次资料

DROP INDEX "interview_process_person_external_range";
ALTER TABLE "interview_process" DROP CONSTRAINT "interview_process_range";
ALTER TABLE "interview_process" DROP CONSTRAINT "interview_process_person_id_person_person_id_fk";
ALTER TABLE "interview_process" ADD COLUMN "source_id" text;

UPDATE "interview_process" ip SET "source_id" = (
	SELECT f.id FROM "profile_source" f
	WHERE f.person_id = ip.person_id AND f.source_kind <> 'hris'
		AND f.visibility = ip.visibility AND f.org_path IS NOT DISTINCT FROM ip.org_path
	ORDER BY (f.source_kind = 'recruiting_batch') DESC, f.captured_at DESC, f.seq DESC LIMIT 1);

DO $$ BEGIN
	IF EXISTS (SELECT FROM "interview_process" WHERE "source_id" IS NULL) THEN
		RAISE EXCEPTION '有面试记录在同一可见范围内找不到外部资料，无法确定归属：请先核对 interview_process 里这些人的资料';
	END IF;
END $$;

ALTER TABLE "interview_process" ALTER COLUMN "source_id" SET NOT NULL;
ALTER TABLE "interview_process" DROP COLUMN "visibility", DROP COLUMN "org_path";
ALTER TABLE "interview_process" ADD CONSTRAINT "interview_process_source_external" UNIQUE("source_id","external_id");
ALTER TABLE "interview_process" ADD CONSTRAINT "interview_process_source" FOREIGN KEY ("source_id","person_id") REFERENCES "profile_source"("id","person_id") ON DELETE cascade ON UPDATE no action;

-- 档案列已在各份资料上，人只留身份

ALTER TABLE "person" DROP CONSTRAINT "person_education_ranked";
ALTER TABLE "person" DROP CONSTRAINT "person_graduation_year_valid_1";
ALTER TABLE "person"
	DROP COLUMN "name", DROP COLUMN "education_level", DROP COLUMN "education_rank", DROP COLUMN "school",
	DROP COLUMN "major", DROP COLUMN "graduation_year", DROP COLUMN "school_tier", DROP COLUMN "overseas_educated";

-- 从档案页上传新版简历时预先指定归属的人

ALTER TABLE "resume_import" ADD COLUMN "target_person_id" text;
ALTER TABLE "resume_import" ADD CONSTRAINT "resume_import_target_person_id_person_person_id_fk" FOREIGN KEY ("target_person_id") REFERENCES "person"("person_id") ON DELETE set null ON UPDATE no action;

-- 视图：可见性只有 visible_source 一处定义，名片与检索目录直接读资料上的档案列

CREATE VIEW {{catalog}}."education" AS (select person_id, nullif(education_level,'') as education, max(education_rank) as education_rank,
		nullif(school,'') as school, nullif(major,'') as major, max(nullif(school_tier,'')) as school_tier,
		case bool_or(overseas_educated) when true then '是' when false then '否' end as overseas,
		graduation_year, start_date, end_date
	from (
		select pe.person_id, pe.education_level, pe.education_rank, pe.school, pe.major,
			pe.school_tier, pe.overseas_educated, pe.graduation_year, pe.start_date, pe.end_date
		from person_education pe join profile_source src on src.id=pe.source_id
		where ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))
		union all
		select src.person_id, src.education_level, src.education_rank, src.school, src.major,
			src.school_tier, src.overseas_educated, src.graduation_year, null::date, null::date
		from profile_source src
		where src.active and ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))
			and coalesce(nullif(src.school,''), nullif(src.major,''), nullif(src.education_level,'')) is not null
			and not exists (select from person_education d where d.source_id=src.id)
	) facts
	group by person_id, school, major, education_level, graduation_year, start_date, end_date);

CREATE VIEW {{catalog}}."experience" AS (select e.id, e.person_id, e.kind, e.experience_type, e.start_date, e.end_date, e.months,
		nullif(e.company, '') as company,
		nullif(e.company_meta ->> 'company_tag', '') as company_tag,
		nullif(e.company_meta ->> 'nature', '') as company_nature,
		coalesce(cx.name, cl.name) as company_name,
		coalesce(cx.group_name, cl.group_name) as company_group,
		nullif(coalesce(cx.main_industries, cl.main_industries), '{}') as main_industries,
		nullif(coalesce(cx.industries, cl.industries), '{}') as industries,
		nullif(coalesce(cx.circles, cl.circles), '{}') as company_circles,
		nullif(e.department, '') as department,
		nullif(e.department_path, '') as department_path,
		nullif(e.title, '') as title, nullif(e.level, '') as level,
		nullif(coalesce(nullif(e.seq_l1, ''), e.seq_inferred_l1), '') as seq_l1,
		nullif(coalesce(nullif(e.seq_l2, ''), e.seq_inferred_l2), '') as seq_l2,
		array(
			with recursive up(word) as (
				select coalesce(t.canonical, ph.text)
				from experience_phrase ep join phrase ph on ph.id = ep.phrase_id
				left join term t on t.word = ph.text
				where ep.experience_id = e.id and ep.route = 'skill'
					and t.excluded is not true
				union
				select t.parent from up join term t on t.word = up.word
				where t.parent is not null
			)
			select word from up order by word) as skills
	from experience e
	left join company_alias exact on exact.raw_name = e.company and e.kind = 'external'
	left join company cx on cx.name = exact.company
	left join (select lower(btrim(raw_name)) as name_key, min(company) as company
		from company_alias group by 1 having min(company) = max(company)) loose
		on loose.name_key = lower(btrim(e.company)) and e.kind = 'external'
	left join company cl on cl.name = loose.company
	where not e.unemployed and ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or e.source_id in (select src.id from profile_source src where ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))))));

CREATE VIEW {{catalog}}."interview" AS (select
		ip.id,
		ip.person_id,
		nullif(ip.recruitment, '') as recruitment,
		nullif(ip.job_title, '') as job_title,
		nullif(ip.job_seq_l1, '') as job_seq_l1,
		nullif(ip.job_seq_l2, '') as job_seq_l2,
		nullif(ip.target_level, '') as target_level,
		ip.applied_at,
		ip.ended_at,
		nullif(ip.outcome, '') as outcome,
		nullif(ip.outcome_reason, '') as outcome_reason,
		nullif(ip.overall_score, '') as overall_score,
		coalesce(r.round_count, 0)::int as round_count,
		case
			when coalesce(r.has_eval, false) or ip.overall_score ~ '[^[:space:]]'
			then '是'
			else '否'
		end as has_evaluation,
		case when ip.evaluation_missing then '是' else '否' end as evaluation_missing,
		r.summary_text
	from interview_process ip
	left join lateral (
		select
			count(*)::int as round_count,
			bool_or(
				concat_ws('', ir.comment, ir.strengths, ir.weaknesses, ir.risks, ir.round_score) ~ '[^[:space:]]'
	or exists (select from jsonb_each_text(ir.dimension_scores) d where d.value ~ '[^[:space:]]')
			) as has_eval,
			nullif(
				string_agg(
					nullif(
						concat_ws(
							chr(10),
							nullif(btrim(ir.comment), ''),
							nullif(btrim(ir.strengths), ''),
							nullif(btrim(ir.weaknesses), ''),
							nullif(btrim(ir.risks), '')
						),
						''
					),
					chr(10)
					order by ir.round_no, ir.id
				),
				''
			) as summary_text
		from interview_round ir
		where ir.process_id = ip.id and ir.person_id = ip.person_id
	) r on true
	where ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or ip.source_id in (select src.id from profile_source src where ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))))));

CREATE VIEW {{catalog}}."interview_round" AS (select
		ir.process_id,
		ir.person_id,
		nullif(ip.job_title, '') as job_title,
		nullif(ip.target_level, '') as target_level,
		ir.round_no,
		nullif(ir.round_name, '') as round_name,
		ir.interviewed_at,
		nullif(ir.result, '') as result,
		nullif(ir.round_score, '') as round_score,
		nullif(btrim(ir.comment), '') as comment,
		nullif(btrim(ir.strengths), '') as strengths,
		nullif(btrim(ir.weaknesses), '') as weaknesses,
		nullif(btrim(ir.risks), '') as risks
	from interview_round ir
	join interview_process ip on ip.id = ir.process_id and ip.person_id = ir.person_id
	where ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or ip.source_id in (select src.id from profile_source src where ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))))));

CREATE VIEW {{catalog}}."person" AS (select person_id,talent_type,nullif(touch_intent,'') as touch_intent,last_touched_at,next_follow_up_at,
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
	case when p.is_employee then '' else coalesce(touch.intent,case when touch.last_touched_at is null then '未触达' else '已联系未明确' end) end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
		and greatest(greatest(po.assigned_at::date, touch.last_touched_at) + 14, touch.next_follow_up_at) >= current_date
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
	max(coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date)) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join lateral(select e.company,e.title from experience e
		where e.source_id=s.id and s.source_kind<>'hris' and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true) card);

CREATE VIEW {{catalog}}."rating" AS (select r.person_id, r.stream, r.period_start, r.period_end, r.value,
		s.rank as value_rank
	from employee_record r
	join record_stream rs on rs.stream = r.stream and rs.kind = 'rating'
	left join scale s on s.stream = r.stream and s.value = r.value
	where r.person_id in (select src.person_id from profile_source src where src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))));

CREATE VIEW {{catalog}}."status" AS (select r.person_id, r.stream, r.value,
		r.period_start as valid_from, r.period_end as valid_to
	from employee_record r
	join record_stream rs on rs.stream = r.stream and rs.kind = 'status'
	where r.person_id in (select src.person_id from profile_source src where src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))));

CREATE VIEW {{catalog}}."touch" AS (select t.person_id, coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) as touched_at, t.intent, t.next_follow_up_at, nullif(btrim(t.notes), '') as notes
 from person_touch t where t.person_id in (select src.person_id from profile_source src where src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))
	and not exists(select from person hired where hired.person_id=t.person_id and hired.is_employee));

CREATE VIEW "person_card" AS (with shown as (select distinct on (src.person_id) src.id,src.person_id,src.source_kind,src.org_path,
		src.name,src.education_level,src.education_rank,src.school,src.major,src.graduation_year,src.school_tier,src.overseas_educated,src.recruitment
	from profile_source src where src.active and ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))
	order by src.person_id,(src.source_kind='hris') desc,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when p.is_employee then '在职员工' else '外部候选人' end as talent_type,
	case when p.is_employee then '' else coalesce(touch.intent,case when touch.last_touched_at is null then '未触达' else '已联系未明确' end) end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
		and greatest(greatest(po.assigned_at::date, touch.last_touched_at) + 14, touch.next_follow_up_at) >= current_date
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
	max(coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date)) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join lateral(select e.company,e.title from experience e
		where e.source_id=s.id and s.source_kind<>'hris' and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true);

CREATE VIEW "scope_member" AS (select s.user_id,src.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true
	join profile_source src on src.source_kind='hris' and starts_with(src.org_path || '>', s.org_path || '>')
	where current_setting('talent.scope', true) = '*' or s.user_id=current_setting('talent.scope', true)
	union select u.id,src.person_id from auth_user u join profile_source src
	on src.source_kind<>'hris' and (src.visibility='public' or (src.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(src.org_path || '>', granted.org_path || '>'))))
	where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none') and (current_setting('talent.scope', true) = '*' or u.id=current_setting('talent.scope', true)));

CREATE VIEW "visible_source" AS (select src.id, src.person_id, src.source_kind from profile_source src where ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))));

-- 读取策略：事实行随所属资料可见

CREATE POLICY "employee_record_in_scope" ON "employee_record" AS PERMISSIVE FOR SELECT TO public USING ("employee_record"."person_id" in (select person_id from visible_source where source_kind='hris'));

CREATE POLICY "employment_scope" ON "employment" AS PERMISSIVE FOR SELECT TO public USING ("employment"."source_id" in (select id from visible_source));

CREATE POLICY "experience_in_scope" ON "experience" AS PERMISSIVE FOR SELECT TO public USING ("experience"."source_id" in (select id from visible_source));

CREATE POLICY "interview_process_visible" ON "interview_process" AS PERMISSIVE FOR SELECT TO public USING ("interview_process"."source_id" in (select id from visible_source));

CREATE POLICY "person_visible" ON "person" AS PERMISSIVE FOR SELECT TO public USING ("person"."person_id" in (select person_id from visible_source));

CREATE POLICY "person_education_source" ON "person_education" AS PERMISSIVE FOR SELECT TO public USING ("person_education"."source_id" in (select id from visible_source));

CREATE POLICY "identity_source" ON "person_identity" AS PERMISSIVE FOR SELECT TO public USING ("person_identity"."source_id" in (select id from visible_source));

CREATE POLICY "person_owner_visible" ON "person_owner" AS PERMISSIVE FOR SELECT TO public USING ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and "person_owner"."person_id" in (select v.person_id from visible_source v
			where v.source_kind<>'hris' or current_setting('talent.scope', true) = '*' or exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none'))));

CREATE POLICY "person_touch_visible" ON "person_touch" AS PERMISSIVE FOR SELECT TO public USING ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and "person_touch"."person_id" in (select v.person_id from visible_source v
			where v.source_kind<>'hris' or current_setting('talent.scope', true) = '*' or exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none'))));

CREATE POLICY "profile_scope" ON "profile_source" AS PERMISSIVE FOR SELECT TO public USING ("profile_source"."id" in (select id from visible_source));

CREATE POLICY "sourcing_member_visible" ON "sourcing_list_member" AS PERMISSIVE FOR SELECT TO public USING ("sourcing_list_member"."list_id" in (select id from sourcing_list) and "sourcing_list_member"."person_id" in (select person_id from visible_source));
