-- 0010_unified_experience_routes：一段经历里核验读得到的文字，全部搜得到。
-- experience_phrase：来源多出任职部门与公司；已解析过的经历补回简历原文，还没解析的经历也连上登记的文字。
--   extract_applied 不动：它在核验结论的内容指纹里，改了已有结论会全部失配。
-- search_turn：不读经历、命中即排除的旧条件，写明只看任职记录、岗位与技能，不因新增的来源多排除人。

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

CREATE FUNCTION pg_temp.on_primary_routes(predicate jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
	select case predicate ->> 'kind'
		when 'true' then guard
		when 'and' then jsonb_set(predicate, '{items}', (predicate -> 'items') || guard)
		else jsonb_build_object('kind', 'and', 'items', jsonb_build_array(predicate, guard))
	end
	from (values ('{"kind":"in","col":"route","hit":true,"values":["role","title","skill"]}'::jsonb)) g(guard)
$$;

-- 还带着旧格式条件的记录留给 db:upgrade-specs，这里改了会触发整行的格式约束
UPDATE "search_turn" SET "spec" = jsonb_set("spec", '{conditions}', (
	select jsonb_agg(
		case when one ->> 'mode' = 'exclude'
			and jsonb_path_exists(one, '$.seek.patterns[*]')
			and not one -> 'seek' ? 'criterion'
			and not jsonb_path_exists(one, '$.predicate.** ? (@.col == "route" && @.hit == true)')
		then jsonb_set(one, '{predicate}', pg_temp.on_primary_routes(one -> 'predicate'))
		else one end order by at)
	from jsonb_array_elements("spec" -> 'conditions') with ordinality as c(one, at)))
WHERE jsonb_path_exists("spec", '$.conditions[*] ? (@.mode == "exclude" && exists(@.seek.patterns[*]) && !exists(@.seek.criterion))')
	AND NOT jsonb_path_exists("spec", '$.conditions[*] ? (!(@.predicate.type() == "object"))');

DROP FUNCTION pg_temp.on_primary_routes(jsonb);
