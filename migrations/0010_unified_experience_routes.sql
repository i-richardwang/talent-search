-- 0010_unified_experience_routes：一段经历里核验读得到的文字，全部搜得到。
-- experience_phrase：来源多出任职部门与公司；已解析过的经历补回简历原文，还没解析的经历也连上登记的文字。
--   extract_applied 不动：它在核验结论的内容指纹里，改了已有结论会全部失配。
-- term.coined：记录该标准词是否由判定方凭空起出；历史词保守置 false，免得失去原文的旧单人岗位名被误当成上位词。

ALTER TABLE "term" ADD COLUMN "coined" boolean NOT NULL DEFAULT false;

ALTER TABLE "experience_phrase" DROP CONSTRAINT "experience_phrase_route_valid_8";
ALTER TABLE "experience_phrase" ADD CONSTRAINT "experience_phrase_route_valid_9" CHECK ("experience_phrase"."route" in ('role', 'title', 'description', 'skill', 'department', 'company'));

CREATE TEMP TABLE "registered_text" ON COMMIT DROP AS
SELECT e.id AS experience_id, t.route, t.text
FROM "experience" e
CROSS JOIN LATERAL (VALUES
	('role', CASE e.kind WHEN 'internal' THEN concat_ws('｜',
		nullif(concat_ws(' · ', nullif(e.seq_l1, ''), nullif(e.seq_l2, ''), nullif(e.seq_l3, '')), ''),
		nullif(e.title, '')) END),
	('department', CASE e.kind WHEN 'internal' THEN coalesce(nullif(e.department_path, ''), e.department) END),
	('title', CASE e.kind WHEN 'external' THEN e.title END),
	('company', CASE e.kind WHEN 'external' THEN e.company END),
	('description', e.description)
) t(route, text)
WHERE NOT e.unemployed AND t.text <> '';

INSERT INTO "phrase" ("text")
SELECT DISTINCT text FROM "registered_text" ORDER BY text
ON CONFLICT ("text_key") DO NOTHING;

INSERT INTO "experience_phrase" ("experience_id", "route", "phrase_id")
SELECT r.experience_id, r.route, p.id
FROM "registered_text" r JOIN "phrase" p ON p.text_key = md5(r.text)
ON CONFLICT DO NOTHING;

ANALYZE "phrase";
ANALYZE "experience_phrase";
