-- 0006_unified_run：搜索理解、助手回复、简历导入与后台任务共用一张运行表。
-- run：状态、租约（持有它的进程定时续租，过期即视为中断）、取消请求与结果；同一对象同时只有一次运行在跑。
-- run_event：运行期间只追加的事件，订阅方按 seq 续读；后台任务的日志也是它，不再反复重写整份日志数组。
-- task_run：只留任务的来历与产出，状态、心跳、日志与错误都移到它的 run 上。
-- search_turn：去掉轮询用的 attempt 四列与相关约束；理解过程只在理解完成时随条件写下，没理解完的进度与原因在 run 上。
-- copilot_message：升级时还标着回复中的消息已经没有进程在跑，改记为没有完成。

CREATE TABLE "run" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"owner_id" text,
	"status" text DEFAULT 'running' NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"error" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "run_state" CHECK ("run"."kind" in ('search_compile','copilot','resume_import','sync','derive','review')
				and "run"."status" in ('running','done','stopped','failed')
				and ("run"."kind" in ('search_compile','copilot','resume_import')) = ("run"."owner_id" is not null)
				and ("run"."status" = 'running') = ("run"."finished_at" is null)
				and ("run"."status" = 'failed') = ("run"."error" is not null))
);
ALTER TABLE "run" ADD CONSTRAINT "run_owner_id_auth_user_id_fk"
	FOREIGN KEY ("owner_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;
CREATE UNIQUE INDEX "run_one_active" ON "run" USING btree ("kind","subject_id") WHERE "run"."status" = 'running';
CREATE INDEX "run_subject_recent" ON "run" USING btree ("kind","subject_id","created_at" DESC NULLS FIRST);
CREATE INDEX "run_owner_active" ON "run" USING btree ("owner_id","kind","status");

CREATE TABLE "run_event" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "run_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"run_id" text NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_event_order" UNIQUE("run_id","seq")
);
ALTER TABLE "run_event" ADD CONSTRAINT "run_event_run_id_run_id_fk"
	FOREIGN KEY ("run_id") REFERENCES "run"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "run" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "run_visible" ON "run" AS PERMISSIVE FOR SELECT TO public USING (
	case "run"."kind"
		when 'copilot' then (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',copilot,') > 0)
		when 'resume_import' then (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)
		else true end
	and (current_setting('talent.scope', true) = '*' or case when "run"."owner_id" is null
		then exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and u.role = 'admin')
		else "run"."owner_id" = current_setting('talent.scope', true) end));
ALTER TABLE "run_event" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "run_event_visible" ON "run_event" AS PERMISSIVE FOR SELECT TO public USING ("run_event"."run_id" in (select id from run));

-- 后台任务：每条记录配一次运行。升级时还标着运行中的已经没有进程在跑，与心跳停掉的一样记为中断。
ALTER TABLE "task_run" ADD COLUMN "run_id" text;
UPDATE "task_run" SET "run_id" = gen_random_uuid()::text;
INSERT INTO "run" ("id", "kind", "subject_id", "status", "lease_until", "error", "created_at", "finished_at")
SELECT t.run_id, t.kind, t.kind,
	case t.status when 'done' then 'done' else 'failed' end,
	coalesce(t.heartbeat_at, t.finished_at, t.started_at),
	case t.status when 'done' then null when 'failed' then coalesce(t.error, 'interrupted') else 'interrupted' end,
	t.started_at,
	coalesce(t.finished_at, t.heartbeat_at, t.started_at)
FROM "task_run" t;
INSERT INTO "run_event" ("run_id", "seq", "type", "payload")
SELECT t.run_id, line.at, 'log', to_jsonb(line.text)
FROM "task_run" t CROSS JOIN LATERAL unnest(t.log) WITH ORDINALITY AS line(text, at);
INSERT INTO "run_event" ("run_id", "seq", "type", "payload")
SELECT r.id, cardinality(t.log) + 1, r.status, jsonb_build_object('error', r.error)
FROM "task_run" t JOIN "run" r ON r.id = t.run_id;

ALTER TABLE "task_run" DROP CONSTRAINT "task_run_status_valid";
ALTER TABLE "task_run"
	DROP COLUMN "status",
	DROP COLUMN "heartbeat_at",
	DROP COLUMN "finished_at",
	DROP COLUMN "log",
	DROP COLUMN "error",
	ALTER COLUMN "run_id" SET NOT NULL;
ALTER TABLE "task_run" ADD CONSTRAINT "task_run_run_id_unique" UNIQUE("run_id");
ALTER TABLE "task_run" ADD CONSTRAINT "task_run_run_id_run_id_fk"
	FOREIGN KEY ("run_id") REFERENCES "run"("id") ON DELETE cascade ON UPDATE no action;

-- 搜索理解：没理解完的每句话配一次已结束的运行，带上已有的过程与没完成的原因；还在处理中的记为中断，页面上可以重试。
INSERT INTO "run" ("kind", "subject_id", "owner_id", "status", "lease_until", "error", "created_at", "finished_at")
SELECT 'search_compile', t.id, t.owner_id,
	case when t.attempt_fault = 'stopped' then 'stopped' else 'failed' end,
	coalesce(t.attempt_started_at, t.created_at),
	case when t.attempt_fault = 'stopped' then null else coalesce(t.attempt_fault, 'interrupted') end,
	coalesce(t.attempt_started_at, t.created_at),
	now()
FROM "search_turn" t WHERE t.raw_text IS NOT NULL AND t.spec IS NULL;
INSERT INTO "run_event" ("run_id", "seq", "type", "payload")
SELECT r.id, step.at, 'step', step.value
FROM "run" r JOIN "search_turn" t ON t.id = r.subject_id
CROSS JOIN LATERAL jsonb_array_elements(coalesce(t.trace, '[]'::jsonb)) WITH ORDINALITY AS step(value, at)
WHERE r.kind = 'search_compile';
INSERT INTO "run_event" ("run_id", "seq", "type", "payload")
SELECT r.id, jsonb_array_length(coalesce(t.trace, '[]'::jsonb)) + 1, r.status, jsonb_build_object('error', r.error)
FROM "run" r JOIN "search_turn" t ON t.id = r.subject_id
WHERE r.kind = 'search_compile';

ALTER TABLE "search_turn"
	DROP CONSTRAINT "search_turn_attempt",
	DROP CONSTRAINT "search_turn_compile_done",
	DROP CONSTRAINT "search_turn_failed";
UPDATE "search_turn" SET "trace" = NULL WHERE "spec" IS NULL;
ALTER TABLE "search_turn"
	DROP COLUMN "attempt",
	DROP COLUMN "attempt_started_at",
	DROP COLUMN "attempt_fault",
	DROP COLUMN "attempt_done";
ALTER TABLE "search_turn" ADD CONSTRAINT "search_turn_settled_trace"
	CHECK ("search_turn"."trace" is null or ("search_turn"."raw_text" is not null and "search_turn"."spec" is not null));

UPDATE "copilot_message" SET
	"status" = 'failed',
	"text" = coalesce(nullif(btrim("text"), ''), '连接已重置，这一轮未能完成，请重试'),
	"activities" = (select jsonb_agg(case when a ->> 'state' = 'running' then a || '{"state":"failed"}'::jsonb else a end) from jsonb_array_elements("activities") a),
	"searches" = (select jsonb_agg(case when s ->> 'status' = 'running' then s || '{"status":"failed"}'::jsonb else s end) from jsonb_array_elements("searches") s)
WHERE "status" = 'running';
