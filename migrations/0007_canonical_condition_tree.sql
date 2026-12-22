-- 0007_canonical_condition_tree：搜索条件只存一种形状 { conditions: [{ …, predicate }] }，predicate 是一棵判断树。
-- 旧记录有两种写法：{ query: { conditions } } 与按栏位写的 { conditions }；外层的 query 在这里去掉。
-- 每条条件里的 SQL 或栏位要用解析器才能换成判断树，由 bun run db:upgrade-specs 完成：
--   约束先只管新写入的；库里没有旧条件时当场核对全部记录，否则由 db:upgrade-specs 换完后核对，核对前应用拒绝读取。

UPDATE "search_turn" SET "spec" = jsonb_build_object('conditions', "spec"->'query'->'conditions')
WHERE jsonb_typeof("spec"->'query'->'conditions') = 'array';

ALTER TABLE "search_turn" ADD CONSTRAINT "search_turn_spec_canonical" CHECK (
	"search_turn"."spec" is null or (
		jsonb_typeof("search_turn"."spec"->'conditions') is not distinct from 'array'
		and not jsonb_path_exists("search_turn"."spec", '$.conditions[*] ? (!(@.predicate.type() == "object"))')
	)
) NOT VALID;

DO $$ BEGIN
	ALTER TABLE "search_turn" VALIDATE CONSTRAINT "search_turn_spec_canonical";
EXCEPTION WHEN check_violation THEN
	RAISE NOTICE '搜索记录里还有旧格式的条件，请接着运行 bun run db:upgrade-specs';
END $$;
