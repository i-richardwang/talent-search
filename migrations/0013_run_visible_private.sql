-- 0013_run_visible_private：收紧 run_visible，copilot 与 resume_import 仅本人可见，不再对 '*' 放行。
DROP POLICY "run_visible" ON "run";
CREATE POLICY "run_visible" ON "run" AS PERMISSIVE FOR SELECT TO public USING (
	case "run"."kind"
		when 'copilot' then (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',copilot,') > 0)
			and "run"."owner_id" = current_setting('talent.scope', true)
		when 'resume_import' then (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)
			and "run"."owner_id" = current_setting('talent.scope', true)
		else (current_setting('talent.scope', true) = '*' or case when "run"."owner_id" is null
			then exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and u.role = 'admin')
			else "run"."owner_id" = current_setting('talent.scope', true) end)
	end
);
