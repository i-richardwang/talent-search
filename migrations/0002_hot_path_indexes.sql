-- 0002_hot_path_indexes：补上高频查询缺的索引；检索目录里公司写法不分大小写与首尾空白。

-- 词表整理按规范词、按上位词回查
CREATE INDEX "term_canonical" ON "term" USING btree ("canonical");

CREATE INDEX "term_parent" ON "term" USING btree ("parent");

-- 审计日志按动作筛选、任务页取每类任务最近一次；倒序与查询的 desc 同为 NULLS FIRST，才能免排序
CREATE INDEX "audit_event_action" ON "audit_event" USING btree ("action","id" DESC NULLS FIRST);

CREATE INDEX "task_run_kind_recent" ON "task_run" USING btree ("kind","started_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);

CREATE INDEX "company_alias_name_key" ON "company_alias" USING btree (lower(btrim(raw_name)));

-- 公司写法原样相等的优先（cx），否则不分大小写与首尾空白、且唯一对到一家时才算（cl，与同步认写法的规则一致），
-- 外部人才库新录入的写法不必等下一次同步。两条连接链各自独立、都是唯一键上的等值连接：
-- 查询不取公司列时规划器能把四个连接整个消掉，取时走哈希连接。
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
	where not e.unemployed and ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or e.id in (select pe.experience_id from profile_experience pe where pe.profile_id in (select src.id from profile_source src where
	(src.source_kind = 'hris' and src.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))) or (src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))))));
