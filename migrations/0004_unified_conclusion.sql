-- 0004_unified_conclusion：模型的结论统一存进按内容寻址的 conclusion 表（函数种类 + 函数版本 + 输入键），
-- 经历只记用到了哪一版结论；核验结论、解析请求与两张缓存表并入后删除，向量缓存随嵌入端点一起退役。
-- 存量数据：核验结论按现有经历换算成新键原样带过去；解析结果里与当前提示词同版的迁入结论表；
-- 已落到说法与推断序列上的解析结果原样保留，只把版本记成水位。

CREATE TABLE "conclusion" (
	"kind" text NOT NULL,
	"fn_version" text NOT NULL,
	"input_key" text NOT NULL,
	"output" jsonb,
	"failed" boolean DEFAULT false NOT NULL,
	"model" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conclusion_kind_fn_version_input_key_pk" PRIMARY KEY("kind","fn_version","input_key"),
	CONSTRAINT "conclusion_kind_valid" CHECK ("conclusion"."kind" in ('assess', 'extract', 'align', 'review', 'resume_parse')),
	CONSTRAINT "conclusion_output_or_failed" CHECK (("conclusion"."output" is null) = "conclusion"."failed"),
	CONSTRAINT "conclusion_assess_valid" CHECK ("conclusion"."kind" <> 'assess' or "conclusion"."failed" or (
				("conclusion"."output" ->> 'verdict') in ('fit','borderline','unfit')
				and (("conclusion"."output" ->> 'score') is null or (("conclusion"."output" ->> 'verdict') in ('fit','borderline') and ("conclusion"."output" ->> 'score') ~ '^(100|[1-9][0-9]?)$'))
				and (("conclusion"."output" ->> 'quote') is null or (("conclusion"."output" ->> 'verdict') in ('fit','borderline') and char_length("conclusion"."output" ->> 'quote') <= 160))
				and (("conclusion"."output" ->> 'reason') is null or char_length("conclusion"."output" ->> 'reason') <= 120)))
);

-- 简历解析的结论含姓名与联系方式，只读角色读不到
ALTER TABLE "conclusion" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "conclusion_without_resumes" ON "conclusion" AS PERMISSIVE FOR SELECT TO public USING ("conclusion"."kind" <> 'resume_parse');

-- 经历：抽取与对齐的输入键，加两个水位。生成列只能用不可变函数，所以与 content_key 一样用 md5 拼接
ALTER TABLE "experience"
	ADD COLUMN "derive_input_key" text GENERATED ALWAYS AS (md5(title || E'\x1f' || company || E'\x1f' || description)) STORED NOT NULL,
	ADD COLUMN "extract_applied" text,
	ADD COLUMN "align_applied" text;

-- 水位 = 函数版本，未能作答的在末尾带 !。同一语义版本内提示词润色不重跑，沿用旧口径：
-- 抽取按提示词指纹认出当前提示词，别的记成 legacy；对齐的提示词随序列目录变，按目录指纹记。
UPDATE "experience" SET
	"extract_applied" = CASE
		WHEN extract_version IS NULL THEN CASE WHEN extract_content_hash IS NOT NULL THEN 'text' END
		WHEN extract_version = 1 THEN 'extract-v1:' || CASE
				WHEN extract_prompt_hash IS NULL
					OR extract_prompt_hash = 'acc8206c38193c3083d555dcb8900c958dba4ac02c0f6d135675f3cc541eff71' THEN 'e7f6aa6dfbb4'
				ELSE 'legacy-' || left(extract_prompt_hash, 12) END
			|| CASE WHEN extract_failed THEN '!' ELSE '' END
		ELSE 'extract-v' || extract_version || ':legacy' END,
	"align_applied" = CASE
		WHEN align_version IS NULL THEN NULL
		WHEN align_version = 1 THEN 'align-v1:' || left(coalesce(align_catalog_hash, ''), 16) || ':f86d2b6cb858'
			|| CASE WHEN align_failed THEN '!' ELSE '' END
		ELSE 'align-v' || align_version || ':legacy' END;

-- 核验结论：旧键含说法指纹，新键改用抽取水位。逐条对上现有经历换算新键；对不上任何现有经历的结论已无处可用，不迁
INSERT INTO "conclusion" ("kind", "fn_version", "input_key", "output", "updated_at")
SELECT DISTINCT ON (v.rubric_version, k.input_key) 'assess', v.rubric_version, k.input_key,
	jsonb_build_object('verdict', v.verdict, 'score', v.match_score, 'quote', v.quote, 'reason', v.reason), v.updated_at
FROM "experience_verdict" v
JOIN (
	SELECT DISTINCT
		md5(jsonb_build_array(e.content_key, coalesce(e.extract_content_hash, md5('[]')), e.seq_inferred_l1, e.seq_inferred_l2)::text) AS old_content,
		md5(jsonb_build_array(e.content_key, coalesce(e.extract_applied, ''), e.seq_inferred_l1, e.seq_inferred_l2)::text) AS new_content
	FROM "experience" e
) seg ON seg.old_content = v.content
CROSS JOIN LATERAL (
	SELECT encode(sha256(convert_to(v.criterion_key || E'\x1f' || seg.new_content, 'UTF8')), 'hex') AS input_key
) k
ORDER BY v.rubric_version, k.input_key, v.updated_at DESC;

-- 解析结果：旧输入键换算成新输入键
CREATE TEMP TABLE "legacy_derive_input" ON COMMIT DROP AS
SELECT DISTINCT
	encode(sha256(convert_to(jsonb_build_array(e.title, e.company, e.description)::text, 'UTF8')), 'hex') AS old_key,
	e.derive_input_key AS new_key
FROM "experience" e;

-- 抽取：只迁当前提示词的结果（旧标准 = sha256('1:' || 提示词指纹)）
INSERT INTO "conclusion" ("kind", "fn_version", "input_key", "output", "failed")
SELECT DISTINCT ON (k.new_key) 'extract', 'extract-v1:e7f6aa6dfbb4', k.new_key, q.result, q.failed
FROM "derive_request" q JOIN "legacy_derive_input" k ON k.old_key = q.input_key
WHERE q.standard = 'd1e3f1bf87918081cea06e35d44de2abf6d22aed9038a5866147b4e05fca5b6e'
	AND (q.result IS NOT NULL OR q.failed)
ORDER BY k.new_key, q.id DESC;

-- 对齐：只迁按现行序列目录作答的结果，认法是已有经历用它落过库
INSERT INTO "conclusion" ("kind", "fn_version", "input_key", "output", "failed")
SELECT DISTINCT ON (k.new_key) 'align', 'align-v1:' || left(c.hash, 16) || ':f86d2b6cb858', k.new_key, q.result, q.failed
FROM "derive_request" q
JOIN "legacy_derive_input" k ON k.old_key = q.input_key
CROSS JOIN (
	SELECT encode(sha256(convert_to(tree::text, 'UTF8')), 'hex') AS hash
	FROM (
		SELECT coalesce(jsonb_agg(jsonb_build_array(seq_l1, seq_l2) ORDER BY seq_l1 COLLATE "C", seq_l2 COLLATE "C"), '[]'::jsonb) AS tree
		FROM "sequence_catalog"
	) s
) c
WHERE (q.result IS NOT NULL OR q.failed)
	AND q.standard IN (
		SELECT encode(sha256(convert_to('1:' || e.align_prompt_hash, 'UTF8')), 'hex')
		FROM "experience" e
		WHERE e.align_version = 1 AND e.align_prompt_hash IS NOT NULL AND e.align_catalog_hash = c.hash
	)
ORDER BY k.new_key, q.id DESC;

DROP TABLE "experience_verdict", "derive_request", "completion_cache", "embedding_cache";

ALTER TABLE "experience"
	DROP CONSTRAINT "experience_derive_versions_positive",
	DROP COLUMN "extract_version",
	DROP COLUMN "extract_prompt_hash",
	DROP COLUMN "extract_content_hash",
	DROP COLUMN "extract_failed",
	DROP COLUMN "align_version",
	DROP COLUMN "align_prompt_hash",
	DROP COLUMN "align_catalog_hash",
	DROP COLUMN "align_failed";

CREATE INDEX "experience_derive_input" ON "experience" USING btree ("derive_input_key");

-- 待判词队列：判定改存结论表，队列行只留问题本身。参考词的来源与判定标准的版本口径都变了，队列清空后按新口径重收
DELETE FROM "review_word";

ALTER TABLE "review_word"
	DROP CONSTRAINT "review_word_judged",
	DROP COLUMN "judge",
	DROP COLUMN "judgment";

ALTER TABLE "review_word" RENAME COLUMN "guide_identity" TO "fn_version";

ALTER TABLE "review_word"
	ADD COLUMN "writers" integer NOT NULL,
	ADD COLUMN "input_key" text GENERATED ALWAYS AS (md5(word || E'\x1f' || people::text || E'\x1f' || near::text)) STORED NOT NULL;

-- 任务运行：状态与心跳写在行上，不再去数据库里找持锁的连接
ALTER TABLE "task_run"
	ADD COLUMN "status" text DEFAULT 'running' NOT NULL,
	ADD COLUMN "heartbeat_at" timestamp with time zone;

UPDATE "task_run" SET "status" = CASE
	WHEN finished_at IS NULL THEN 'interrupted'
	WHEN error IS NULL THEN 'done'
	ELSE 'failed' END;

ALTER TABLE "task_run" ADD CONSTRAINT "task_run_status_valid" CHECK ("task_run"."status" in ('running', 'done', 'failed', 'interrupted')
	and ("task_run"."status" in ('done', 'failed')) = ("task_run"."finished_at" is not null)
	and ("task_run"."status" = 'failed') = ("task_run"."error" is not null));

-- 同一个人的两份资料写了同一段经历时，检索只算可见的最早一份：月数、段数、依据与核验都不重复
CREATE INDEX "experience_person_content" ON "experience" USING btree ("person_id","content_key");

CREATE OR REPLACE VIEW {{catalog}}."experience" AS (select e.id, e.person_id, e.kind, e.experience_type, e.start_date, e.end_date, e.months,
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
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))))
		and not exists (
			select 1 from experience twin
			where twin.person_id = e.person_id and twin.content_key = e.content_key and twin.id < e.id
				and ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or twin.source_id in (select src.id from profile_source src where ((src.source_kind='hris' and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true) and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))) or (src.source_kind<>'hris' and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))))))));
