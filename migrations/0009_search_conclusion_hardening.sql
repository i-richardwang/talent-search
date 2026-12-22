-- 0009_search_conclusion_hardening：搜索条件与核验结论的两处收紧。
-- conclusion：核验结论的键改成「判据 : 经历内容」，按判据取全部结论走前缀索引。
--   升级前的核验结论是另一个版本，不会再命中，用到时重新核验。
-- search_turn：文字匹配里「空值当空文本比」的旧标记，换成各种否定判断统一的「没填的也算」，每条条件找到的人不变。

CREATE INDEX "conclusion_assess_prefix" ON "conclusion" USING btree ("fn_version", "input_key" text_pattern_ops) WHERE "kind" = 'assess';

CREATE FUNCTION pg_temp.with_include_null(node jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
declare
	bare jsonb;
	without jsonb;
	blank jsonb;
begin
	if jsonb_typeof(node) = 'array' then
		return (select coalesce(jsonb_agg(pg_temp.with_include_null(item) order by at), '[]')
			from jsonb_array_elements(node) with ordinality as one(item, at));
	end if;
	if jsonb_typeof(node) <> 'object' then
		return node;
	end if;
	if not node ? 'coalesceBlank' then
		return (select coalesce(jsonb_object_agg(key, pg_temp.with_include_null(value)), '{}') from jsonb_each(node));
	end if;

	bare := node - 'coalesceBlank' - 'negated';
	-- 空文本也对得上的写法（全是 %）：没填的算「含」，不算「不含」
	if node ->> 'pattern' ~ '^%*$' then
		blank := (bare - 'pattern' - 'caseInsensitive') || '{"kind":"null"}';
		if node ? 'negated' then
			return jsonb_build_object('kind', 'and', 'items',
				jsonb_build_array(blank || '{"isNull":false}', bare || '{"negated":true}'));
		end if;
		return jsonb_build_object('kind', 'or', 'items',
			jsonb_build_array(blank || '{"isNull":true}', bare));
	end if;
	without := bare || '{"negated":true,"includeNull":true}';
	if node ? 'negated' then
		return without;
	end if;
	return jsonb_build_object('kind', 'not', 'item', without);
end $$;

UPDATE "search_turn" SET "spec" = jsonb_set("spec", '{conditions}', (
	select jsonb_agg(jsonb_set(one, '{predicate}', pg_temp.with_include_null(one -> 'predicate')) order by at)
	from jsonb_array_elements("spec" -> 'conditions') with ordinality as c(one, at)))
WHERE jsonb_path_exists("spec", '$.conditions[*].predicate.**.coalesceBlank');

DROP FUNCTION pg_temp.with_include_null(jsonb);
