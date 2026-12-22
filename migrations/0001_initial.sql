-- 0001_initial：迁移机制启用时的完整结构，与此前 db:push 建出的库逐项一致。
-- 未限定 schema 的对象建在执行时的 search_path 首位；{{catalog}} 由迁移引擎换成检索目录的 schema 名。

-- 表、列约束与行级安全开关

CREATE TABLE "account_scope" (
	"user_id" text NOT NULL,
	"org_path" text NOT NULL,
	CONSTRAINT "account_scope_user_id_org_path_pk" PRIMARY KEY("user_id","org_path"),
	CONSTRAINT "account_scope_org_path_set" CHECK ("account_scope"."org_path" <> '')
);

CREATE TABLE "api_token" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"scope" text NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_token_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "api_token_fields" CHECK ("api_token"."scope" in ('read','operate') and "api_token"."name" = btrim("api_token"."name") and char_length("api_token"."name") between 1 and 60)
);

CREATE TABLE "audit_event" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_event_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text,
	"action" text NOT NULL,
	"person_ids" text[],
	"text" text,
	"account_id" text,
	CONSTRAINT "audit_event_actor_subject_v2" CHECK (
		("audit_event"."user_id" is null) = ("audit_event"."action" = 'derive-read') and
		case
			when "audit_event"."action" in ('view','resume-preview','resume-download','derive-read','export','talent-add','talent-link','talent-remove') then
				coalesce(cardinality("audit_event"."person_ids"),0) > 0 and array_position("audit_event"."person_ids", null) is null and
				"audit_event"."text" is null and "audit_event"."account_id" is null
			when "audit_event"."action" = 'search' then "audit_event"."text" is not null and "audit_event"."person_ids" is null and "audit_event"."account_id" is null
			when "audit_event"."action" in ('create-account','reset-password','grant-admin','revoke-admin','disable-account','enable-account','set-scope','create-token','revoke-token') then
				"audit_event"."account_id" is not null and "audit_event"."text" is null and "audit_event"."person_ids" is null
			when "audit_event"."action" in ('request-derive','request-review','enable-derive-schedule','disable-derive-schedule')
				then num_nonnulls("audit_event"."text", "audit_event"."person_ids", "audit_event"."account_id") = 0
			when "audit_event"."action" = 'workspace-op' then
				"audit_event"."text" is not null and "audit_event"."account_id" is null and
				("audit_event"."person_ids" is null or (cardinality("audit_event"."person_ids") > 0 and array_position("audit_event"."person_ids", null) is null))
			else false end)
);

CREATE TABLE "auth_account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);

CREATE TABLE "auth_session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	CONSTRAINT "auth_session_token_unique" UNIQUE("token")
);

CREATE TABLE "auth_user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"username" text NOT NULL,
	"role" text,
	"external_pool_access" text DEFAULT 'operate' NOT NULL,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp with time zone,
	CONSTRAINT "auth_user_email_unique" UNIQUE("email"),
	CONSTRAINT "auth_user_username_unique" UNIQUE("username"),
	CONSTRAINT "external_pool_access_valid" CHECK ("auth_user"."external_pool_access" in ('none','read','operate'))
);

CREATE TABLE "auth_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "company" (
	"name" text PRIMARY KEY NOT NULL,
	"group_name" text NOT NULL,
	"industries" text[] NOT NULL,
	"main_industries" text[] NOT NULL,
	"circles" text[] NOT NULL
);

CREATE TABLE "company_alias" (
	"raw_name" text PRIMARY KEY NOT NULL,
	"company" text NOT NULL
);

CREATE TABLE "completion_cache" (
	"identity" text NOT NULL,
	"text_sha" text NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "completion_cache_identity_text_sha_pk" PRIMARY KEY("identity","text_sha")
);

CREATE TABLE "copilot_message" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "copilot_message_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"session_id" text NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'done' NOT NULL,
	"activities" jsonb,
	"proposal" jsonb,
	"searches" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "copilot_message_status_1" CHECK ("copilot_message"."status" in ('running','done','stopped','failed')),
	CONSTRAINT "copilot_message_role" CHECK ("copilot_message"."role" in ('user','assistant'))
);

ALTER TABLE "copilot_message" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "copilot_session" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"owner_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"search_root_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "copilot_session_title_length" CHECK (char_length("copilot_session"."title") <= 200)
);

ALTER TABLE "copilot_session" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "derive_request" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "derive_request_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"standard" text NOT NULL,
	"input_key" text NOT NULL,
	"experience_id" integer,
	"result" jsonb,
	"failed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "derive_request_standard_input_key_unique" UNIQUE("standard","input_key"),
	CONSTRAINT "derive_request_result_or_failure" CHECK ("derive_request"."result" is null or not "derive_request"."failed")
);

CREATE TABLE "derive_schedule" (
	"kind" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	CONSTRAINT "derive_schedule_kind_derive" CHECK ("derive_schedule"."kind" = 'derive')
);

CREATE TABLE "embedding_cache" (
	"space_id" text NOT NULL,
	"model" text NOT NULL,
	"text_sha" text NOT NULL,
	"embedding" real[] NOT NULL,
	CONSTRAINT "embedding_cache_space_id_model_text_sha_pk" PRIMARY KEY("space_id","model","text_sha"),
	CONSTRAINT "embedding_cache_dim" CHECK (array_ndims("embedding_cache"."embedding") = 1
				and cardinality("embedding_cache"."embedding") = 1024)
);

CREATE TABLE "employee_record" (
	"person_id" text NOT NULL,
	"stream" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date,
	"value" text NOT NULL,
	CONSTRAINT "employee_record_person_id_stream_period_start_pk" PRIMARY KEY("person_id","stream","period_start"),
	CONSTRAINT "employee_record_period_ordered" CHECK ("employee_record"."period_end" is null or "employee_record"."period_end" >= "employee_record"."period_start")
);

ALTER TABLE "employee_record" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "employment" (
	"person_id" text PRIMARY KEY NOT NULL,
	"emp_id" text NOT NULL,
	"cur_dept" text DEFAULT '' NOT NULL,
	"cur_dept_path" text DEFAULT '' NOT NULL,
	"cur_title" text DEFAULT '' NOT NULL,
	"cur_seq_l1" text DEFAULT '' NOT NULL,
	"cur_seq_l2" text DEFAULT '' NOT NULL,
	"cur_seq_l3" text DEFAULT '' NOT NULL,
	"cur_level" text DEFAULT '' NOT NULL,
	"cur_level_band" text DEFAULT '' NOT NULL,
	"cur_level_rank" integer,
	"hire_date" date,
	"recruitment" text DEFAULT '' NOT NULL,
	CONSTRAINT "employment_emp_id_unique" UNIQUE("emp_id"),
	CONSTRAINT "employment_level_ranked" CHECK (("employment"."cur_level_band"='')=("employment"."cur_level_rank" is null))
);

ALTER TABLE "employment" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "experience" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "experience_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"experience_type" text DEFAULT 'work' NOT NULL,
	"unemployed" boolean DEFAULT false NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"company" text DEFAULT '' NOT NULL,
	"department" text DEFAULT '' NOT NULL,
	"department_path" text DEFAULT '' NOT NULL,
	"company_meta" jsonb,
	"title" text DEFAULT '' NOT NULL,
	"seq_l1" text DEFAULT '' NOT NULL,
	"seq_l2" text DEFAULT '' NOT NULL,
	"seq_l3" text DEFAULT '' NOT NULL,
	"seq_inferred_l1" text DEFAULT '' NOT NULL,
	"seq_inferred_l2" text DEFAULT '' NOT NULL,
	"level" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"months" integer NOT NULL,
	"content_key" text GENERATED ALWAYS AS (md5(person_id || E'\x1f' || kind || E'\x1f' || unemployed::text || E'\x1f' || (start_date - date '1970-01-01')::text || E'\x1f' || coalesce((end_date - date '1970-01-01')::text, '') || E'\x1f' || company || E'\x1f' || department || E'\x1f' || department_path || E'\x1f' || coalesce(company_meta::text, '') || E'\x1f' || title || E'\x1f' || seq_l1 || E'\x1f' || seq_l2 || E'\x1f' || seq_l3 || E'\x1f' || level || E'\x1f' || description || case when experience_type = 'work' then '' else E'\x1f' || experience_type end)) STORED NOT NULL,
	"extract_version" integer,
	"extract_prompt_hash" text,
	"extract_content_hash" text,
	"extract_failed" boolean DEFAULT false NOT NULL,
	"align_version" integer,
	"align_prompt_hash" text,
	"align_catalog_hash" text,
	"align_failed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "experience_content_key_unique" UNIQUE("content_key"),
	CONSTRAINT "segment_person_identity" UNIQUE("id","person_id"),
	CONSTRAINT "experience_kind_valid" CHECK ("experience"."kind" in ('internal', 'external')),
	CONSTRAINT "experience_type_valid_1" CHECK ("experience"."experience_type" in ('work', 'internship', 'project')),
	CONSTRAINT "experience_type_scope_1" CHECK (("experience"."kind" = 'external' and not "experience"."unemployed") or "experience"."experience_type" = 'work'),
	CONSTRAINT "experience_place_by_kind" CHECK (case "experience"."kind" when 'internal' then "experience"."company" = '' else "experience"."department" = '' and "experience"."department_path" = '' end),
	CONSTRAINT "experience_unemployed_external" CHECK (not "experience"."unemployed" or "experience"."kind" = 'external'),
	CONSTRAINT "experience_derive_versions_positive" CHECK (("experience"."extract_version" is null or "experience"."extract_version" > 0)
				and ("experience"."align_version" is null or "experience"."align_version" > 0)),
	CONSTRAINT "experience_months_positive" CHECK ("experience"."months" > 0),
	CONSTRAINT "experience_dates_ordered" CHECK ("experience"."end_date" is null or "experience"."end_date" >= "experience"."start_date")
);

ALTER TABLE "experience" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "experience_phrase" (
	"experience_id" integer NOT NULL,
	"route" text NOT NULL,
	"phrase_id" integer NOT NULL,
	"engagement" text,
	CONSTRAINT "experience_phrase_experience_id_route_phrase_id_pk" PRIMARY KEY("experience_id","route","phrase_id"),
	CONSTRAINT "experience_phrase_route_valid_8" CHECK ("experience_phrase"."route" in ('role', 'title', 'description', 'skill')),
	CONSTRAINT "experience_phrase_engagement_valid_1" CHECK ("experience_phrase"."engagement" in ('主导', '做过', '提到'))
);

ALTER TABLE "experience_phrase" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "experience_verdict" (
	"rubric_version" text NOT NULL,
	"criterion_key" text NOT NULL,
	"content" text NOT NULL,
	"verdict" text NOT NULL,
	"match_score" integer,
	"quote" text,
	"reason" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "experience_verdict_rubric_version_criterion_key_content_pk" PRIMARY KEY("rubric_version","criterion_key","content"),
	CONSTRAINT "experience_verdict_tri_state_v1" CHECK ("experience_verdict"."verdict" in ('fit','borderline','unfit')
				and ("experience_verdict"."match_score" is null or ("experience_verdict"."verdict" in ('fit','borderline') and "experience_verdict"."match_score" between 1 and 100))
				and ("experience_verdict"."quote" is null or ("experience_verdict"."verdict" in ('fit','borderline') and char_length("experience_verdict"."quote") <= 160))
				and ("experience_verdict"."reason" is null or char_length("experience_verdict"."reason") <= 120))
);

CREATE TABLE "industry" (
	"name" text PRIMARY KEY NOT NULL,
	"parent" text
);

CREATE TABLE "interview_process" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "interview_process_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"person_id" text NOT NULL,
	"external_id" text NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"org_path" text,
	"captured_at" date,
	"recruitment" text DEFAULT '' NOT NULL,
	"job_title" text DEFAULT '' NOT NULL,
	"job_seq_l1" text DEFAULT '' NOT NULL,
	"job_seq_l2" text DEFAULT '' NOT NULL,
	"target_level" text DEFAULT '' NOT NULL,
	"applied_at" date,
	"ended_at" date,
	"outcome" text DEFAULT '' NOT NULL,
	"outcome_reason" text DEFAULT '' NOT NULL,
	"overall_score" text DEFAULT '' NOT NULL,
	"evaluation_missing" boolean DEFAULT false NOT NULL,
	CONSTRAINT "interview_process_person_identity" UNIQUE("id","person_id"),
	CONSTRAINT "interview_process_range" CHECK (("interview_process"."visibility"='public' and "interview_process"."org_path" is null) or
	("interview_process"."visibility"='org' and "interview_process"."org_path" is not null and btrim("interview_process"."org_path")<>'')),
	CONSTRAINT "interview_process_external_set_1" CHECK (btrim("interview_process"."external_id") <> ''),
	CONSTRAINT "interview_process_dates_ordered_1" CHECK ("interview_process"."applied_at" is null or "interview_process"."ended_at" is null or "interview_process"."ended_at" >= "interview_process"."applied_at")
);

ALTER TABLE "interview_process" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "interview_round" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "interview_round_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"process_id" integer NOT NULL,
	"person_id" text NOT NULL,
	"round_no" integer NOT NULL,
	"round_name" text DEFAULT '' NOT NULL,
	"interviewed_at" date,
	"result" text DEFAULT '' NOT NULL,
	"round_score" text DEFAULT '' NOT NULL,
	"dimension_scores" jsonb,
	"comment" text DEFAULT '' NOT NULL,
	"strengths" text DEFAULT '' NOT NULL,
	"weaknesses" text DEFAULT '' NOT NULL,
	"risks" text DEFAULT '' NOT NULL,
	CONSTRAINT "interview_round_order_1" UNIQUE("process_id","round_no"),
	CONSTRAINT "interview_round_no_positive_1" CHECK ("interview_round"."round_no" > 0)
);

ALTER TABLE "interview_round" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "person" (
	"person_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"education_level" text DEFAULT '' NOT NULL,
	"education_rank" integer,
	"school" text DEFAULT '' NOT NULL,
	"major" text DEFAULT '' NOT NULL,
	"graduation_year" integer,
	"school_tier" text DEFAULT '' NOT NULL,
	"overseas_educated" boolean,
	CONSTRAINT "person_education_ranked" CHECK (("person"."education_level"='')=("person"."education_rank" is null)),
	CONSTRAINT "person_graduation_year_valid_1" CHECK ("person"."graduation_year" is null or "person"."graduation_year" between 1950 and 2100)
);

ALTER TABLE "person" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "person_education" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "person_education_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"person_id" text NOT NULL,
	"visibility" text NOT NULL,
	"org_path" text,
	"school" text DEFAULT '' NOT NULL,
	"major" text DEFAULT '' NOT NULL,
	"education_level" text DEFAULT '' NOT NULL,
	"education_rank" integer,
	"school_tier" text DEFAULT '' NOT NULL,
	"overseas_educated" boolean,
	"start_date" date,
	"end_date" date,
	"graduation_year" integer,
	CONSTRAINT "person_education_range" CHECK (("person_education"."visibility"='public' and "person_education"."org_path" is null) or
	("person_education"."visibility"='org' and "person_education"."org_path" is not null and btrim("person_education"."org_path")<>'')),
	CONSTRAINT "person_education_level_ranked_1" CHECK (("person_education"."education_level"='')=("person_education"."education_rank" is null)),
	CONSTRAINT "person_education_dates_ordered_1" CHECK ("person_education"."start_date" is null or "person_education"."end_date" is null or "person_education"."end_date" >= "person_education"."start_date"),
	CONSTRAINT "person_education_grad_year_valid_1" CHECK ("person_education"."graduation_year" is null or "person_education"."graduation_year" between 1950 and 2100),
	CONSTRAINT "person_education_has_content_1" CHECK ("person_education"."school" <> '' or "person_education"."major" <> '' or "person_education"."education_level" <> '')
);

ALTER TABLE "person_education" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "person_identity" (
	"person_id" text NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"visibility" text,
	"org_path" text,
	CONSTRAINT "person_identity_range" CHECK (("person_identity"."visibility" is null and "person_identity"."org_path" is null) or ("person_identity"."visibility"='public' and "person_identity"."org_path" is null) or
	("person_identity"."visibility"='org' and "person_identity"."org_path" is not null and btrim("person_identity"."org_path")<>''))
);

ALTER TABLE "person_identity" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "person_owner" (
	"person_id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE "person_owner" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "person_touch" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "person_touch_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"person_id" text NOT NULL,
	"author_id" text,
	"touched_at" date,
	"intent" text,
	"next_follow_up_at" date,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_touch_has_content" CHECK ("person_touch"."touched_at" is not null or "person_touch"."intent" is not null or "person_touch"."next_follow_up_at" is not null or "person_touch"."notes" ~ '[^[:space:]]'),
	CONSTRAINT "person_touch_notes_length" CHECK (char_length("person_touch"."notes")<=2000),
	CONSTRAINT "person_touch_intent_valid_1" CHECK ("person_touch"."intent" in ('积极看机会','开放可聊','暂不看机会','流程中','暂不联系')),
	CONSTRAINT "person_touch_follow_up_order" CHECK ("person_touch"."next_follow_up_at" >= "person_touch"."touched_at")
);

ALTER TABLE "person_touch" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "phrase" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "phrase_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"text" text NOT NULL,
	"text_key" text GENERATED ALWAYS AS (md5(text)) STORED NOT NULL,
	CONSTRAINT "phrase_text_key_unique" UNIQUE("text_key")
);

CREATE TABLE "profile_experience" (
	"profile_id" text NOT NULL,
	"person_id" text NOT NULL,
	"experience_id" integer NOT NULL,
	CONSTRAINT "profile_experience_profile_id_experience_id_pk" PRIMARY KEY("profile_id","experience_id")
);

ALTER TABLE "profile_experience" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "profile_source" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "profile_source_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"person_id" text NOT NULL,
	"source_kind" text NOT NULL,
	"visibility" text,
	"org_path" text,
	"resume_file_id" text,
	"filename" text,
	"created_by" text,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recruitment" text DEFAULT '' NOT NULL,
	"parsed" jsonb,
	CONSTRAINT "profile_person_identity" UNIQUE("id","person_id"),
	CONSTRAINT "profile_range" CHECK (("profile_source"."visibility" is null and "profile_source"."org_path" is null) or ("profile_source"."visibility"='public' and "profile_source"."org_path" is null) or
	("profile_source"."visibility"='org' and "profile_source"."org_path" is not null and btrim("profile_source"."org_path")<>'')),
	CONSTRAINT "profile_origin_3" CHECK (("profile_source"."source_kind"='hris' and "profile_source"."visibility" is null and "profile_source"."resume_file_id" is null and "profile_source"."parsed" is null) or
	("profile_source"."source_kind"='pdf_resume' and "profile_source"."visibility" is not null and "profile_source"."resume_file_id" is not null and "profile_source"."parsed" is not null and "profile_source"."filename" is not null) or
	("profile_source"."source_kind"='recruiting_batch' and "profile_source"."visibility" is not null and "profile_source"."resume_file_id" is null and "profile_source"."parsed" is not null))
);

ALTER TABLE "profile_source" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "record_stream" (
	"stream" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"period" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	CONSTRAINT "record_stream_kind_valid" CHECK ("record_stream"."kind" in ('rating', 'status'))
);

CREATE TABLE "resume_file" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resume_file_sha256_unique" UNIQUE("sha256")
);

ALTER TABLE "resume_file" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "resume_import" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"org_path" text,
	"owner_id" text NOT NULL,
	"file_id" text,
	"filename" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"draft" jsonb,
	"touch" jsonb,
	"person_id" text,
	"message" text DEFAULT '' NOT NULL,
	CONSTRAINT "resume_import_range" CHECK (("resume_import"."visibility"='public' and "resume_import"."org_path" is null) or
	("resume_import"."visibility"='org' and "resume_import"."org_path" is not null and btrim("resume_import"."org_path")<>'')),
	CONSTRAINT "resume_import_state_valid_2" CHECK ("resume_import"."status" in ('queued','processing','review','failed','added','duplicate','cancelled'))
);

ALTER TABLE "resume_import" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "review_word" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "review_word_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"guide_identity" text NOT NULL,
	"word" text NOT NULL,
	"people" integer NOT NULL,
	"near" jsonb NOT NULL,
	"collected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"judge" text,
	"judgment" jsonb,
	CONSTRAINT "review_word_word_unique" UNIQUE("word"),
	CONSTRAINT "review_word_judged" CHECK (("review_word"."judge" is null) = ("review_word"."judgment" is null))
);

CREATE TABLE "scale" (
	"stream" text NOT NULL,
	"value" text NOT NULL,
	"rank" integer NOT NULL,
	CONSTRAINT "scale_stream_value_pk" PRIMARY KEY("stream","value")
);

CREATE TABLE "search_turn" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"root_turn_id" text NOT NULL,
	"parent_turn_id" text,
	"raw_text" text,
	"spec" jsonb,
	"notes" jsonb,
	"trace" jsonb,
	"attempt" text,
	"attempt_started_at" timestamp with time zone,
	"attempt_fault" text,
	"attempt_done" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_turn_line" UNIQUE("parent_turn_id"),
	CONSTRAINT "search_turn_owner" UNIQUE("id","owner_id"),
	CONSTRAINT "search_turn_state" CHECK ("search_turn"."spec" is not null or "search_turn"."raw_text" is not null),
	CONSTRAINT "search_turn_notes" CHECK ("search_turn"."notes" is null or "search_turn"."spec" is not null),
	CONSTRAINT "search_turn_attempt" CHECK (("search_turn"."raw_text" is null or "search_turn"."attempt" is not null)
				and ("search_turn"."attempt" is null) = ("search_turn"."attempt_started_at" is null)
				and ("search_turn"."attempt" is null) = ("search_turn"."trace" is null)),
	CONSTRAINT "search_turn_compile_done" CHECK (case when "search_turn"."raw_text" is null
				then "search_turn"."attempt" is null and not "search_turn"."attempt_done"
				else "search_turn"."attempt_done" = ("search_turn"."spec" is not null) end),
	CONSTRAINT "search_turn_failed" CHECK ("search_turn"."attempt_fault" is null
				or ("search_turn"."attempt" is not null and not "search_turn"."attempt_done"))
);

CREATE TABLE "sequence_catalog" (
	"seq_l1" text NOT NULL,
	"seq_l2" text NOT NULL,
	CONSTRAINT "sequence_catalog_seq_l1_seq_l2_pk" PRIMARY KEY("seq_l1","seq_l2"),
	CONSTRAINT "sequence_catalog_names" CHECK (btrim("sequence_catalog"."seq_l1") <> '' and btrim("sequence_catalog"."seq_l2") <> '')
);

CREATE TABLE "sourcing_list" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"brief" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"org_path" text,
	"search_root_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sourcing_list_fields" CHECK (name = btrim(name) and char_length(name) between 1 and 80 and char_length(brief) <= 1000 and status in ('active','archived')),
	CONSTRAINT "sourcing_list_visibility_org_1" CHECK (("sourcing_list"."visibility"='private' and "sourcing_list"."org_path" is null) or ("sourcing_list"."visibility"='org' and "sourcing_list"."org_path" is not null and btrim("sourcing_list"."org_path")<>''))
);

ALTER TABLE "sourcing_list" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "sourcing_list_member" (
	"list_id" text NOT NULL,
	"person_id" text NOT NULL,
	"updated_by" text,
	"stage" text DEFAULT '待评估' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sourcing_list_member_list_id_person_id_pk" PRIMARY KEY("list_id","person_id"),
	CONSTRAINT "sourcing_note_length" CHECK (char_length(note) <= 500),
	CONSTRAINT "sourcing_member_stage_valid_2" CHECK ("sourcing_list_member"."stage" in ('待评估','跟进中','已推荐','暂不考虑'))
);

ALTER TABLE "sourcing_list_member" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "task_run" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_run_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"trigger" text,
	"processed" integer,
	"request_event_id" integer,
	"source" text DEFAULT '' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"log" text[] NOT NULL,
	"error" text,
	CONSTRAINT "task_run_request_event_id_unique" UNIQUE("request_event_id"),
	CONSTRAINT "task_run_request_origin" CHECK (
		("task_run"."trigger" is null or "task_run"."trigger" in ('schedule','result','import','admin','cli')) and
		("task_run"."request_event_id" is not null) = ("task_run"."trigger" is not distinct from 'admin')
	),
	CONSTRAINT "task_run_segment_count" CHECK ("task_run"."processed" is null or ("task_run"."kind" = 'derive' and "task_run"."processed" >= 0))
);

CREATE TABLE "term" (
	"word" text PRIMARY KEY NOT NULL,
	"canonical" text NOT NULL,
	"alias_sent_back" boolean DEFAULT false NOT NULL,
	"parent" text,
	"excluded" boolean DEFAULT false NOT NULL,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "term_parent_on_canonical" CHECK ("term"."parent" is null or ("term"."canonical" = "term"."word" and "term"."parent" <> "term"."word")),
	CONSTRAINT "term_excluded_alone" CHECK (not "term"."excluded" or ("term"."canonical" = "term"."word" and "term"."parent" is null))
);

-- 外键

ALTER TABLE "account_scope" ADD CONSTRAINT "account_scope_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "api_token" ADD CONSTRAINT "api_token_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_account_id_auth_user_id_fk" FOREIGN KEY ("account_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "auth_account" ADD CONSTRAINT "auth_account_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "auth_session" ADD CONSTRAINT "auth_session_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "company_alias" ADD CONSTRAINT "company_alias_company_company_name_fk" FOREIGN KEY ("company") REFERENCES "company"("name") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "copilot_message" ADD CONSTRAINT "copilot_message_session_id_copilot_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "copilot_session"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "copilot_session" ADD CONSTRAINT "copilot_session_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "auth_user"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "copilot_session" ADD CONSTRAINT "copilot_session_search_root_id_search_turn_id_fk" FOREIGN KEY ("search_root_id") REFERENCES "search_turn"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "derive_request" ADD CONSTRAINT "derive_request_experience_id_experience_id_fk" FOREIGN KEY ("experience_id") REFERENCES "experience"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "employee_record" ADD CONSTRAINT "employee_record_person_id_employment_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "employment"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "employee_record" ADD CONSTRAINT "employee_record_stream_record_stream_stream_fk" FOREIGN KEY ("stream") REFERENCES "record_stream"("stream") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "employment" ADD CONSTRAINT "employment_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "experience" ADD CONSTRAINT "experience_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "experience_phrase" ADD CONSTRAINT "experience_phrase_experience_id_experience_id_fk" FOREIGN KEY ("experience_id") REFERENCES "experience"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "experience_phrase" ADD CONSTRAINT "experience_phrase_phrase_id_phrase_id_fk" FOREIGN KEY ("phrase_id") REFERENCES "phrase"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "industry" ADD CONSTRAINT "industry_parent_industry_name_fk" FOREIGN KEY ("parent") REFERENCES "industry"("name") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "interview_process" ADD CONSTRAINT "interview_process_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "interview_round" ADD CONSTRAINT "interview_round_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "interview_round" ADD CONSTRAINT "interview_round_same_person" FOREIGN KEY ("process_id","person_id") REFERENCES "interview_process"("id","person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "person_education" ADD CONSTRAINT "person_education_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "person_identity" ADD CONSTRAINT "person_identity_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "person_owner" ADD CONSTRAINT "person_owner_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "person_owner" ADD CONSTRAINT "person_owner_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "person_touch" ADD CONSTRAINT "person_touch_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "person_touch" ADD CONSTRAINT "person_touch_author_id_auth_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "profile_experience" ADD CONSTRAINT "profile_experience_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "profile_experience" ADD CONSTRAINT "origin_same_person" FOREIGN KEY ("profile_id","person_id") REFERENCES "profile_source"("id","person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "profile_experience" ADD CONSTRAINT "segment_same_person" FOREIGN KEY ("experience_id","person_id") REFERENCES "experience"("id","person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_source_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_source_resume_file_id_resume_file_id_fk" FOREIGN KEY ("resume_file_id") REFERENCES "resume_file"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "profile_source" ADD CONSTRAINT "profile_source_created_by_auth_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "resume_import" ADD CONSTRAINT "resume_import_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "resume_import" ADD CONSTRAINT "resume_import_file_id_resume_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "resume_file"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "resume_import" ADD CONSTRAINT "resume_import_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "search_turn" ADD CONSTRAINT "search_turn_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "search_turn" ADD CONSTRAINT "search_turn_chain" FOREIGN KEY ("root_turn_id","owner_id") REFERENCES "search_turn"("id","owner_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "search_turn" ADD CONSTRAINT "search_turn_parent" FOREIGN KEY ("parent_turn_id") REFERENCES "search_turn"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "sourcing_list" ADD CONSTRAINT "sourcing_list_owner_id_auth_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "auth_user"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "sourcing_list" ADD CONSTRAINT "sourcing_list_search_root_id_search_turn_id_fk" FOREIGN KEY ("search_root_id") REFERENCES "search_turn"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "sourcing_list_member" ADD CONSTRAINT "sourcing_list_member_list_id_sourcing_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "sourcing_list"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "sourcing_list_member" ADD CONSTRAINT "sourcing_list_member_person_id_person_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "person"("person_id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "sourcing_list_member" ADD CONSTRAINT "sourcing_list_member_updated_by_auth_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "auth_user"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "task_run" ADD CONSTRAINT "task_run_request_event_id_audit_event_id_fk" FOREIGN KEY ("request_event_id") REFERENCES "audit_event"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "term" ADD CONSTRAINT "term_parent_term_word_fk" FOREIGN KEY ("parent") REFERENCES "term"("word") ON DELETE no action ON UPDATE no action;

-- 索引

CREATE INDEX "api_token_user" ON "api_token" USING btree ("user_id");

CREATE INDEX "audit_event_operations" ON "audit_event" USING btree ("id") WHERE "audit_event"."user_id" is not null;

CREATE INDEX "audit_event_people" ON "audit_event" USING gin ("person_ids");

CREATE INDEX "auth_account_user" ON "auth_account" USING btree ("user_id");

CREATE INDEX "auth_session_user" ON "auth_session" USING btree ("user_id");

CREATE INDEX "auth_verification_identifier" ON "auth_verification" USING btree ("identifier");

CREATE INDEX "copilot_message_order" ON "copilot_message" USING btree ("session_id","id");

CREATE UNIQUE INDEX "copilot_message_one_running" ON "copilot_message" USING btree ("session_id") WHERE status='running';

CREATE INDEX "copilot_session_recent" ON "copilot_session" USING btree ("owner_id","updated_at");

CREATE INDEX "derive_request_experience" ON "derive_request" USING btree ("experience_id");

CREATE INDEX "derive_request_pending" ON "derive_request" USING btree ("standard","id") WHERE "derive_request"."result" is null and not "derive_request"."failed";

CREATE INDEX "experience_person" ON "experience" USING btree ("person_id","start_date");

CREATE INDEX "experience_phrase_phrase" ON "experience_phrase" USING btree ("phrase_id");

CREATE UNIQUE INDEX "interview_process_person_external_range" ON "interview_process" USING btree ("person_id","external_id","visibility",coalesce("org_path", ''));

CREATE INDEX "interview_process_person" ON "interview_process" USING btree ("person_id","ended_at","applied_at","id");

CREATE INDEX "interview_round_person" ON "interview_round" USING btree ("person_id","process_id","round_no");

CREATE INDEX "person_education_person" ON "person_education" USING btree ("person_id","graduation_year","id");

CREATE UNIQUE INDEX "person_identity_key" ON "person_identity" USING btree ("kind","value","person_id",coalesce("visibility", ''),coalesce("org_path", ''));

CREATE UNIQUE INDEX "external_emp_identity" ON "person_identity" USING btree ("value") WHERE "person_identity"."kind"='emp_id';

CREATE INDEX "identity_person" ON "person_identity" USING btree ("person_id");

CREATE INDEX "person_owner_owner" ON "person_owner" USING btree ("owner_id","person_id");

CREATE INDEX "person_touch_person_date" ON "person_touch" USING btree ("person_id","touched_at","id");

CREATE INDEX "phrase_text" ON "phrase" USING hash ("text");

CREATE INDEX "profile_experience_segment" ON "profile_experience" USING btree ("experience_id");

CREATE UNIQUE INDEX "hris_profile_per_person" ON "profile_source" USING btree ("person_id") WHERE "profile_source"."source_kind"='hris';

CREATE UNIQUE INDEX "recruiting_batch_profile_per_range" ON "profile_source" USING btree ("person_id","visibility",coalesce("org_path", '')) WHERE "profile_source"."source_kind"='recruiting_batch';

CREATE UNIQUE INDEX "profile_original_per_range" ON "profile_source" USING btree ("resume_file_id","person_id","visibility",coalesce("org_path", '')) WHERE "profile_source"."resume_file_id" is not null;

CREATE INDEX "profile_versions" ON "profile_source" USING btree ("person_id","visibility","org_path","captured_at");

CREATE INDEX "resume_import_work" ON "resume_import" USING btree ("created_at","id") WHERE "resume_import"."status" in ('queued','processing');

CREATE INDEX "search_turn_root" ON "search_turn" USING btree ("root_turn_id");

CREATE INDEX "search_turn_recent" ON "search_turn" USING btree ("owner_id","created_at");

CREATE INDEX "sourcing_list_owner" ON "sourcing_list" USING btree ("owner_id","status");

CREATE INDEX "sourcing_list_member_person" ON "sourcing_list_member" USING btree ("person_id");

-- @derived
-- 以下视图与读取策略不存数据。存量库登记本迁移（db:migrate --baseline）时不重建上面的表，只按这一段重建它们。
-- 视图按创建者权限运行、绕过基表行级安全，凡涉及可选模块的都在定义里检查 talent.modules。

CREATE VIEW {{catalog}}."education" AS (with stages as (
		select pe.person_id, pe.visibility, pe.org_path, pe.education_level, pe.education_rank, pe.school, pe.major,
			pe.school_tier, pe.overseas_educated, pe.graduation_year, pe.start_date, pe.end_date
		from person_education pe where ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (pe.visibility='public' or (pe.visibility='org' and pe.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))
	), latest as (
		select distinct on (src.person_id, src.visibility, src.org_path) src.person_id, src.visibility, src.org_path, src.parsed
		from profile_source src where src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))
		order by src.person_id, src.visibility, src.org_path, src.captured_at desc, src.seq desc
	), summaries as (
		select person_id, null::text as visibility, null::text as org_path, education_level, education_rank, school, major,
			school_tier, overseas_educated, graduation_year from person where person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))
		union all
		select person_id, visibility, org_path, coalesce(parsed->>'education',''),
			array_position(array['高中及以下','大专','本科','硕士','博士'], parsed->>'education'),
			coalesce(parsed->>'school',''), coalesce(parsed->>'major',''), parsed->>'schoolTier',
			case parsed->>'overseas' when 'true' then true when 'false' then false end,
			case when (parsed->>'graduationYear') ~ '^[0-9]{4}$' then (parsed->>'graduationYear')::int end
		from latest
	), facts as (
		select * from stages
		union all
		select s.*, null::date, null::date from summaries s
		where coalesce(nullif(s.school,''), nullif(s.major,''), nullif(s.education_level,'')) is not null
			and not exists (select from stages d where d.person_id=s.person_id
				and d.visibility is not distinct from s.visibility and d.org_path is not distinct from s.org_path)
	)
	select person_id, nullif(education_level,'') as education, max(education_rank) as education_rank,
		nullif(school,'') as school, nullif(major,'') as major, max(nullif(school_tier,'')) as school_tier,
		case bool_or(overseas_educated) when true then '是' when false then '否' end as overseas,
		graduation_year, start_date, end_date from facts
	group by person_id, school, major, education_level, graduation_year, start_date, end_date);

CREATE VIEW {{catalog}}."experience" AS (select e.id, e.person_id, e.kind, e.experience_type, e.start_date, e.end_date, e.months,
		nullif(e.company, '') as company,
		nullif(e.company_meta ->> 'company_tag', '') as company_tag,
		nullif(e.company_meta ->> 'nature', '') as company_nature,
		c.name as company_name, c.group_name as company_group,
		nullif(c.main_industries, '{}') as main_industries,
		nullif(c.industries, '{}') as industries,
		nullif(c.circles, '{}') as company_circles,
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
	left join company_alias ca on ca.raw_name = e.company and e.kind = 'external'
	left join company c on c.name = ca.company
	where not e.unemployed and ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or e.id in (select pe.experience_id from profile_experience pe where pe.profile_id in (select src.id from profile_source src where
	(src.source_kind = 'hris' and src.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))) or (src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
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
	where ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*'
		or ip.person_id in (select src.person_id from profile_source src
	where src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))
		or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and ip.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))))) and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (ip.visibility='public' or (ip.visibility='org' and ip.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))));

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
	where ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*'
		or ip.person_id in (select src.person_id from profile_source src
	where src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))
		or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and ip.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))))) and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (ip.visibility='public' or (ip.visibility='org' and ip.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))));

CREATE VIEW {{catalog}}."person" AS (select person_id,talent_type,nullif(touch_intent,'') as touch_intent,last_touched_at,next_follow_up_at,
		nullif(cur_level_band, '') as level_band, cur_level_rank as level_rank,
		nullif(education_level, '') as education, education_rank,
		nullif(school, '') as school, nullif(major, '') as major, graduation_year,
		nullif(school_tier, '') as school_tier,
		case overseas_educated when true then '是' when false then '否' end as overseas,
		nullif(recruitment, '') as recruitment, hire_date,
		nullif(cur_dept, '') as cur_dept, nullif(cur_seq_l1, '') as cur_seq_l1,
		nullif(cur_seq_l2, '') as cur_seq_l2, nullif(cur_seq_l3, '') as cur_seq_l3
	from (with hr as (select * from employment where person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))),
	latest_profile as (select distinct on (src.person_id) src.id,src.person_id,src.parsed,src.recruitment from profile_source src
	where src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))) order by src.person_id,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when h.person_id is not null then '在职员工' else '外部候选人' end as talent_type,
	case when h.person_id is null then coalesce(touch.intent,case when touch.last_touched_at is null then '未触达' else '已联系未明确' end) else '' end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
		and greatest(greatest(po.assigned_at::date, touch.last_touched_at) + 14, touch.next_follow_up_at) >= current_date
		then exists(select from profile_source ext where ext.person_id=po.person_id and ext.visibility is not null
		and (ext.visibility='public' or (ext.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(ext.org_path || '>', granted.org_path || '>')))))
		and not exists(select from employment e where e.person_id=po.person_id and exists(select from account_scope granted where granted.user_id=u.id and starts_with(e.cur_dept_path || '>', granted.org_path || '>')))
		else false end as owner_protected,
	coalesce(j.company,'') as recent_company,coalesce(j.title,'') as recent_title,
	case when h.person_id is not null then p.name else d.parsed->>'name' end as name,
	case when h.person_id is not null then p.school else coalesce(d.parsed->>'school','') end as school,
	case when h.person_id is not null then p.major else coalesce(d.parsed->>'major','') end as major,
	case when h.person_id is not null then p.graduation_year else case when (d.parsed->>'graduationYear') ~ '^[0-9]{4}$' then (d.parsed->>'graduationYear')::int end end as graduation_year,
	case when h.person_id is not null then p.education_level else coalesce(d.parsed->>'education','') end as education_level,
	case when h.person_id is not null then p.education_rank else array_position(array['高中及以下','大专','本科','硕士','博士'],d.parsed->>'education') end as education_rank,
	case when h.person_id is not null then p.school_tier else coalesce(d.parsed->>'schoolTier','') end as school_tier,
	case when h.person_id is not null then p.overseas_educated else case d.parsed->>'overseas' when 'true' then true when 'false' then false end end as overseas_educated,
	coalesce(h.cur_dept,'') as cur_dept,coalesce(h.cur_dept_path,'') as cur_dept_path,coalesce(h.cur_title,'') as cur_title,
	coalesce(h.cur_seq_l1,'') as cur_seq_l1,coalesce(h.cur_seq_l2,'') as cur_seq_l2,coalesce(h.cur_seq_l3,'') as cur_seq_l3,
	coalesce(h.cur_level,'') as cur_level,coalesce(h.cur_level_band,'') as cur_level_band,h.cur_level_rank,h.hire_date,
	case when h.person_id is not null then h.recruitment else coalesce(nullif(d.recruitment,''),d.parsed->>'recruitment','') end as recruitment
	from person p left join hr h using(person_id) left join latest_profile d using(person_id)
	left join person_owner po on (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and h.person_id is null and po.person_id=p.person_id
	left join auth_user u on u.id=po.owner_id
	left join (select t.person_id,(array_agg(t.intent order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc) filter(where t.intent is not null))[1] as intent,
	max(coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date)) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on h.person_id is null and touch.person_id=p.person_id
	left join lateral(select e.company,e.title from profile_experience pe join experience e on e.id=pe.experience_id
		where pe.profile_id=d.id and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true
	where h.person_id is not null or d.person_id is not null) card);

CREATE VIEW {{catalog}}."rating" AS (select r.person_id, r.stream, r.period_start, r.period_end, r.value,
		s.rank as value_rank
	from employee_record r
	join record_stream rs on rs.stream = r.stream and rs.kind = 'rating'
	left join scale s on s.stream = r.stream and s.value = r.value
	where r.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true)));

CREATE VIEW {{catalog}}."scale" AS (select stream, value, rank from scale);

CREATE VIEW {{catalog}}."status" AS (select r.person_id, r.stream, r.value,
		r.period_start as valid_from, r.period_end as valid_to
	from employee_record r
	join record_stream rs on rs.stream = r.stream and rs.kind = 'status'
	where r.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true)));

CREATE VIEW {{catalog}}."touch" AS (select t.person_id, coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) as touched_at, t.intent, t.next_follow_up_at, nullif(btrim(t.notes), '') as notes
 from person_touch t where t.person_id in (select src.person_id from profile_source src
	where src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))) and t.person_id not in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true)));

CREATE VIEW "person_card" AS (with hr as (select * from employment where person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))),
	latest_profile as (select distinct on (src.person_id) src.id,src.person_id,src.parsed,src.recruitment from profile_source src
	where src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))) order by src.person_id,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when h.person_id is not null then '在职员工' else '外部候选人' end as talent_type,
	case when h.person_id is null then coalesce(touch.intent,case when touch.last_touched_at is null then '未触达' else '已联系未明确' end) else '' end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
		and greatest(greatest(po.assigned_at::date, touch.last_touched_at) + 14, touch.next_follow_up_at) >= current_date
		then exists(select from profile_source ext where ext.person_id=po.person_id and ext.visibility is not null
		and (ext.visibility='public' or (ext.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(ext.org_path || '>', granted.org_path || '>')))))
		and not exists(select from employment e where e.person_id=po.person_id and exists(select from account_scope granted where granted.user_id=u.id and starts_with(e.cur_dept_path || '>', granted.org_path || '>')))
		else false end as owner_protected,
	coalesce(j.company,'') as recent_company,coalesce(j.title,'') as recent_title,
	case when h.person_id is not null then p.name else d.parsed->>'name' end as name,
	case when h.person_id is not null then p.school else coalesce(d.parsed->>'school','') end as school,
	case when h.person_id is not null then p.major else coalesce(d.parsed->>'major','') end as major,
	case when h.person_id is not null then p.graduation_year else case when (d.parsed->>'graduationYear') ~ '^[0-9]{4}$' then (d.parsed->>'graduationYear')::int end end as graduation_year,
	case when h.person_id is not null then p.education_level else coalesce(d.parsed->>'education','') end as education_level,
	case when h.person_id is not null then p.education_rank else array_position(array['高中及以下','大专','本科','硕士','博士'],d.parsed->>'education') end as education_rank,
	case when h.person_id is not null then p.school_tier else coalesce(d.parsed->>'schoolTier','') end as school_tier,
	case when h.person_id is not null then p.overseas_educated else case d.parsed->>'overseas' when 'true' then true when 'false' then false end end as overseas_educated,
	coalesce(h.cur_dept,'') as cur_dept,coalesce(h.cur_dept_path,'') as cur_dept_path,coalesce(h.cur_title,'') as cur_title,
	coalesce(h.cur_seq_l1,'') as cur_seq_l1,coalesce(h.cur_seq_l2,'') as cur_seq_l2,coalesce(h.cur_seq_l3,'') as cur_seq_l3,
	coalesce(h.cur_level,'') as cur_level,coalesce(h.cur_level_band,'') as cur_level_band,h.cur_level_rank,h.hire_date,
	case when h.person_id is not null then h.recruitment else coalesce(nullif(d.recruitment,''),d.parsed->>'recruitment','') end as recruitment
	from person p left join hr h using(person_id) left join latest_profile d using(person_id)
	left join person_owner po on (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and h.person_id is null and po.person_id=p.person_id
	left join auth_user u on u.id=po.owner_id
	left join (select t.person_id,(array_agg(t.intent order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc) filter(where t.intent is not null))[1] as intent,
	max(coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date)) as last_touched_at,(array_agg(t.next_follow_up_at order by coalesce(t.touched_at,(t.created_at at time zone 'UTC')::date) desc,t.created_at desc,t.id desc))[1] as next_follow_up_at
	from person_touch t where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) group by t.person_id) touch on h.person_id is null and touch.person_id=p.person_id
	left join lateral(select e.company,e.title from profile_experience pe join experience e on e.id=pe.experience_id
		where pe.profile_id=d.id and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true
	where h.person_id is not null or d.person_id is not null);

CREATE VIEW "scope_member" AS (select h.* from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) h where current_setting('talent.scope', true) = '*' or h.user_id=current_setting('talent.scope', true)
	union select u.id,src.person_id from auth_user u join profile_source src
	on src.visibility is not null and (src.visibility='public' or (src.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(src.org_path || '>', granted.org_path || '>'))))
	where (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none') and (current_setting('talent.scope', true) = '*' or u.id=current_setting('talent.scope', true)));

CREATE VIEW "term_in_use" WITH (security_invoker = true) AS (with recursive written as (
			select distinct p.text as word, coalesce(t.canonical, p.text) as head, e.person_id
			from experience_phrase ep
			join phrase p on p.id = ep.phrase_id
			join experience e on e.id = ep.experience_id and not e.unemployed
			left join term t on t.word = p.text
			where ep.route in ('skill', 'title')
		), own as (
			select word, head, count(*)::int as writers from written group by word, head
		), up(word, person_id) as (
			select head, person_id from written
			union
			select t.parent, up.person_id from up
			join term t on t.word = up.word and t.parent is not null
		)
		select under.word, under.people, coalesce(own.writers, 0) as writers
		from (select word, count(*)::int as people from up group by word) under
		left join own on own.word = under.word
		union all
		select word, writers, writers from own where word <> head);

CREATE VIEW "visible_employment" AS (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true));

CREATE VIEW "visible_profile" AS (select src.id from profile_source src where
	(src.source_kind = 'hris' and src.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))) or (src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true))))))))));

CREATE VIEW "visible_segment" AS (select pe.experience_id from profile_experience pe where pe.profile_id in (select src.id from profile_source src where
	(src.source_kind = 'hris' and src.person_id in (select e.person_id from employment e where current_setting('talent.scope', true) = '*'
		union all select m.person_id from (select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on starts_with(e.cur_dept_path || '>', s.org_path || '>')) m where m.user_id = current_setting('talent.scope', true))) or (src.visibility is not null and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (src.visibility='public' or (src.visibility='org' and src.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))))));

-- 读取策略：只约束 talent_reader 这类非属主角色，属主写入不受限

CREATE POLICY "copilot_message_private" ON "copilot_message" AS PERMISSIVE FOR SELECT TO public USING ("copilot_message"."session_id" in (select id from copilot_session));

CREATE POLICY "copilot_session_private" ON "copilot_session" AS PERMISSIVE FOR SELECT TO public USING ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',copilot,') > 0) and "copilot_session"."owner_id" = current_setting('talent.scope', true));

CREATE POLICY "employee_record_in_scope" ON "employee_record" AS PERMISSIVE FOR SELECT TO public USING ("employee_record"."person_id" in (select person_id from visible_employment));

CREATE POLICY "employment_scope" ON "employment" AS PERMISSIVE FOR SELECT TO public USING ("employment"."person_id" in (select person_id from visible_employment));

CREATE POLICY "experience_in_scope" ON "experience" AS PERMISSIVE FOR SELECT TO public USING ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or "experience"."id" in (select experience_id from visible_segment));

CREATE POLICY "experience_phrase_in_scope" ON "experience_phrase" AS PERMISSIVE FOR SELECT TO public USING ("experience_phrase"."experience_id" in (select id from experience));

CREATE POLICY "interview_process_visible" ON "interview_process" AS PERMISSIVE FOR SELECT TO public USING (((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*'
		or "interview_process"."person_id" in (select person_id from profile_source where visibility is not null)
		or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and "interview_process"."person_id" in (select person_id from visible_employment)))) and ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*' or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and (interview_process.visibility='public' or (interview_process.visibility='org' and interview_process.org_path || '>' ^@ any(array(
		select granted.org_path || '>' from account_scope granted where granted.user_id=current_setting('talent.scope', true)))))))));

CREATE POLICY "interview_round_visible" ON "interview_round" AS PERMISSIVE FOR SELECT TO public USING ("interview_round"."process_id" in (select id from interview_process));

CREATE POLICY "person_canonical_hr" ON "person" AS PERMISSIVE FOR SELECT TO public USING ((current_setting('talent.scope', true) = '*' and (coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0)) or "person"."person_id" in (select person_id from visible_employment));

CREATE POLICY "person_education_source" ON "person_education" AS PERMISSIVE FOR SELECT TO public USING ((person_education.person_id,coalesce(person_education.visibility,''),coalesce(person_education.org_path,''))
		in (select src.person_id,coalesce(src.visibility,''),coalesce(src.org_path,'') from profile_source src));

CREATE POLICY "identity_source" ON "person_identity" AS PERMISSIVE FOR SELECT TO public USING ((person_identity.person_id,coalesce(person_identity.visibility,''),coalesce(person_identity.org_path,''))
		in (select src.person_id,coalesce(src.visibility,''),coalesce(src.org_path,'') from profile_source src));

CREATE POLICY "person_owner_visible" ON "person_owner" AS PERMISSIVE FOR SELECT TO public USING (((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*'
		or "person_owner"."person_id" in (select person_id from profile_source where visibility is not null)
		or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and "person_owner"."person_id" in (select person_id from visible_employment)))));

CREATE POLICY "person_touch_visible" ON "person_touch" AS PERMISSIVE FOR SELECT TO public USING (((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and (current_setting('talent.scope', true) = '*'
		or "person_touch"."person_id" in (select person_id from profile_source where visibility is not null)
		or (exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access <> 'none')) and "person_touch"."person_id" in (select person_id from visible_employment)))));

CREATE POLICY "origin_scope" ON "profile_experience" AS PERMISSIVE FOR SELECT TO public USING ("profile_experience"."profile_id" in (select id from visible_profile));

CREATE POLICY "profile_scope" ON "profile_source" AS PERMISSIVE FOR SELECT TO public USING ("profile_source"."id" in (select id from visible_profile));

CREATE POLICY "file_scope" ON "resume_file" AS PERMISSIVE FOR SELECT TO public USING ("resume_file"."id" in (select resume_file_id from profile_source where resume_file_id is not null) or "resume_file"."id" in (select file_id from resume_import where status in ('review','failed')));

CREATE POLICY "import_owner_scope" ON "resume_import" AS PERMISSIVE FOR SELECT TO public USING ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',pool,') > 0) and "resume_import"."owner_id"=current_setting('talent.scope', true) and exists(select from auth_user u where u.id=current_setting('talent.scope', true) and u.banned is not true and (u.role = 'admin' or u.external_pool_access = 'operate')
				and (resume_import.visibility='public' or (resume_import.visibility='org' and exists(select from account_scope granted where granted.user_id=u.id and starts_with(resume_import.org_path || '>', granted.org_path || '>'))))));

CREATE POLICY "sourcing_list_visible" ON "sourcing_list" AS PERMISSIVE FOR SELECT TO public USING ((coalesce(current_setting('talent.modules', true), '') = '*' or strpos(',' || coalesce(current_setting('talent.modules', true), '') || ',', ',sourcing,') > 0) and (current_setting('talent.scope', true) = '*' or exists(select from auth_user u where u.id = current_setting('talent.scope', true) and u.banned is not true and (u.id = "sourcing_list"."owner_id" or ("sourcing_list"."visibility" = 'org' and exists(select from account_scope s where s.user_id=u.id and starts_with("sourcing_list"."org_path" || '>', s.org_path || '>')))))));

CREATE POLICY "sourcing_member_visible" ON "sourcing_list_member" AS PERMISSIVE FOR SELECT TO public USING ("sourcing_list_member"."list_id" in (select id from sourcing_list) and "sourcing_list_member"."person_id" in (select person_id from visible_employment union all select person_id from profile_source where visibility is not null));
