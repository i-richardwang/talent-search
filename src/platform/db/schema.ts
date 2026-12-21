import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	date,
	foreignKey,
	index,
	integer,
	jsonb,
	pgPolicy,
	pgSchema,
	pgTable,
	pgView,
	primaryKey,
	real,
	text,
	timestamp,
	unique,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import {
	ACCOUNT_ACTIONS,
	AUDIT_ACTIONS,
	PEOPLE_ACTIONS,
	TASK_ACTIONS,
} from "#/kernel/audit";
import { POOL_ACCESS, TOKEN_NAME_MAX, TOKEN_SCOPES } from "#/kernel/auth";
import { EDUCATION_LADDER } from "#/kernel/education";
import { ENGAGEMENTS } from "#/kernel/engagement";
import {
	type CompanyMeta,
	EXPERIENCE_KINDS,
	EXPERIENCE_TYPES,
	ROUTES,
	type Route,
} from "#/kernel/experience";
import { ORG_SEPARATOR } from "#/kernel/org";
import type { Resume } from "#/kernel/resume";
import type { TurnNotes } from "#/kernel/search/intent";
import type { SearchSpec } from "#/kernel/search/spec";
import type { TraceStep } from "#/kernel/search/trace";
import {
	LIST_STATUSES,
	LIST_VISIBILITIES,
	MEMBER_STAGES,
} from "#/kernel/sourcing-list";
import { TASK_KINDS, TASK_TRIGGERS } from "#/kernel/task";
import { TOUCH_INTENTS, type Touch } from "#/kernel/touch";
import { PROFILE_VISIBILITIES } from "#/kernel/visibility";
import type {
	CopilotActivity,
	CopilotSearch,
	CopilotStoredProposal,
} from "#/kernel/workspace-ops";
import {
	CAN_OPERATE_POOL,
	CAN_READ_POOL,
	externalTo,
	moduleEnabledSql,
	orgContains,
	rangeVisibleTo,
	rangeVisibleToViewer,
} from "./access";
import { TOUCH_DAY, TOUCH_ORDER } from "./touch-order";

export const authUser = pgTable(
	"auth_user",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		email: text("email").notNull().unique(),
		emailVerified: boolean("email_verified").notNull().default(false),
		image: text("image"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
		username: text("username").notNull().unique(),
		role: text("role"),
		externalPoolAccess: text("external_pool_access", { enum: POOL_ACCESS })
			.notNull()
			.default("operate"),
		banned: boolean("banned").default(false),
		banReason: text("ban_reason"),
		banExpires: timestamp("ban_expires", { withTimezone: true }),
	},
	(t) => [
		check(
			"external_pool_access_valid",
			sql`${t.externalPoolAccess} in ('none','read','operate')`,
		),
	],
);

export const accountScope = pgTable(
	"account_scope",
	{
		userId: text("user_id")
			.notNull()
			.references(() => authUser.id, { onDelete: "cascade" }),
		orgPath: text("org_path").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.orgPath] }),
		check("account_scope_org_path_set", sql`${t.orgPath} <> ''`),
	],
);

export const authSession = pgTable(
	"auth_session",
	{
		id: text("id").primaryKey(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		token: text("token").notNull().unique(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.$onUpdate(() => new Date()),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		userId: text("user_id")
			.notNull()
			.references(() => authUser.id, { onDelete: "cascade" }),
		impersonatedBy: text("impersonated_by"),
	},
	(t) => [index("auth_session_user").on(t.userId)],
);

export const authAccount = pgTable(
	"auth_account",
	{
		id: text("id").primaryKey(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => authUser.id, { onDelete: "cascade" }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: timestamp("access_token_expires_at", {
			withTimezone: true,
		}),
		refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
			withTimezone: true,
		}),
		scope: text("scope"),
		password: text("password"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("auth_account_user").on(t.userId)],
);

export const authVerification = pgTable(
	"auth_verification",
	{
		id: text("id").primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	(t) => [index("auth_verification_identifier").on(t.identifier)],
);

const SEPARATOR = sql.raw(`'${ORG_SEPARATOR}'`);

const SCOPE_SETTING = "current_setting('talent.scope', true)";
const SCOPE = sql.raw(SCOPE_SETTING);
const ALL = sql`${SCOPE} = '*'`;
/** 外部人才库与寻访清单未启用时，即使全部范围也读不到对应数据；切换形态无需改库。 */
const POOL_ON = sql.raw(moduleEnabledSql("pool"));
const SOURCING_ON = sql.raw(moduleEnabledSql("sourcing"));
const READS_EXTERNAL = sql`exists(select from auth_user u where u.id=${SCOPE} and u.banned is not true and ${sql.raw(CAN_READ_POOL)})`;
const MEMBERS = sql`select distinct s.user_id, e.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true join employment e
	on ${sql.raw(orgContains("s.org_path", "e.cur_dept_path"))}`;
const HR = sql`select e.person_id from employment e where ${ALL}
		union all select m.person_id from (${MEMBERS}) m where m.user_id = ${SCOPE}`;
/** 当前查看者开通了外部人才库，且外部资料的可见范围对其开放；row 为带 visibility/org_path 的行（表名或别名）。 */
function rangeVisible(row: string) {
	return sql`(${POOL_ON} and (${ALL} or (${READS_EXTERNAL} and ${sql.raw(rangeVisibleToViewer(SCOPE_SETTING, `${row}.visibility`, `${row}.org_path`))})))`;
}
const EXTERNAL_PEOPLE = sql`select src.person_id from profile_source src
	where src.visibility is not null and ${rangeVisible("src")}`;
const PROFILES = sql`select src.id from profile_source src where
	(src.source_kind = 'hris' and src.person_id in (${HR})) or (src.visibility is not null and ${rangeVisible("src")})`;
const SEGMENTS = sql`select pe.experience_id from profile_experience pe where pe.profile_id in (${PROFILES})`;
// 策略内子查询本身受 profile_source 行级安全约束，只剩当前账号可见的资料。
const POLICY_SCOPE = {
	external: sql`select person_id from profile_source where visibility is not null`,
	employees: sql`select person_id from visible_employment`,
};
const CATALOG_SCOPE = { external: EXTERNAL_PEOPLE, employees: HR };
function visibleHistory(personId: SQLWrapper, scope: typeof POLICY_SCOPE) {
	return sql`(${POOL_ON} and (${ALL}
		or ${personId} in (${scope.external})
		or (${READS_EXTERNAL} and ${personId} in (${scope.employees}))))`;
}
/**
 * 身份与教育只随同一可见范围内仍可见的资料暴露；HRIS 范围为 visibility、org_path 皆空。
 * 用不相关子查询只算一次可见资料集合，相关子查询会对每行重跑 profile_source 的行级策略。
 */
function visibleWithSource(table: string) {
	return sql.raw(`(${table}.person_id,coalesce(${table}.visibility,''),coalesce(${table}.org_path,''))
		in (select src.person_id,coalesce(src.visibility,''),coalesce(src.org_path,'') from profile_source src)`);
}
function readPolicy(name: string, using: SQL) {
	return pgPolicy(name, { for: "select", to: "public", using });
}
// CHECK 约束不能带绑定参数，需将枚举字面量内联到 SQL。
const enumValues = (values: readonly string[]) =>
	sql
		.join(
			values.map((value) => sql`${value}`),
			sql`,`,
		)
		.inlineParams();

/** 个人访问令牌只存 SHA-256 摘要；明文仅在签发时返回一次。 */
export const apiToken = pgTable(
	"api_token",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => authUser.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		prefix: text("prefix").notNull(),
		tokenHash: text("token_hash").notNull().unique(),
		scope: text("scope", { enum: TOKEN_SCOPES }).notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }),
		lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		index("api_token_user").on(t.userId),
		check(
			"api_token_fields",
			sql`${t.scope} in (${enumValues(TOKEN_SCOPES)}) and ${t.name} = btrim(${t.name}) and char_length(${t.name}) between 1 and ${sql.raw(String(TOKEN_NAME_MAX))}`,
		),
	],
);
export const scopeMember = pgView("scope_member", {
	user_id: text("user_id").notNull(),
	person_id: text("person_id").notNull(),
}).as(sql`select h.* from (${MEMBERS}) h where ${ALL} or h.user_id=${SCOPE}
	union select u.id,src.person_id from auth_user u join profile_source src
	on src.visibility is not null and ${sql.raw(rangeVisibleTo("u.id", "src.visibility", "src.org_path"))}
	where ${POOL_ON} and u.banned is not true and ${sql.raw(CAN_READ_POOL)} and (${ALL} or u.id=${SCOPE})`);
export const visibleEmployment = pgView("visible_employment", {
	person_id: text("person_id").notNull(),
}).as(HR);
export const visibleProfile = pgView("visible_profile", {
	id: text("id").notNull(),
}).as(PROFILES);
export const visibleSegment = pgView("visible_segment", {
	experience_id: integer("experience_id").notNull(),
}).as(SEGMENTS);
const id = () => text("id").primaryKey().default(sql`gen_random_uuid()::text`);
const created = () =>
	timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const accountId = (column: string, onDelete?: "set null") =>
	text(column).references(() => authUser.id, { onDelete });
const bio = () => ({
	name: text("name").notNull(),
	educationLevel: text("education_level").notNull().default(""),
	educationRank: integer("education_rank"),
	school: text("school").notNull().default(""),
	major: text("major").notNull().default(""),
	graduationYear: integer("graduation_year"),
	schoolTier: text("school_tier").notNull().default(""),
	overseasEducated: boolean("overseas_educated"),
});
/** 外部资料可见范围列；HRIS 资料在可空版本中 visibility、org_path 皆为空。 */
const range = () => ({
	visibility: text("visibility", { enum: PROFILE_VISIBILITIES })
		.notNull()
		.default("public"),
	orgPath: text("org_path"),
});
const rangeOrHris = () => ({
	visibility: text("visibility", { enum: PROFILE_VISIBILITIES }),
	orgPath: text("org_path"),
});
const ORG_RANGE = (t: { visibility: AnyPgColumn; orgPath: AnyPgColumn }) =>
	sql`(${t.visibility}='public' and ${t.orgPath} is null) or
	(${t.visibility}='org' and ${t.orgPath} is not null and btrim(${t.orgPath})<>'')`;
function rangeCheck(
	name: string,
	t: { visibility: AnyPgColumn; orgPath: AnyPgColumn },
) {
	return check(name, ORG_RANGE(t));
}
function rangeOrHrisCheck(
	name: string,
	t: { visibility: AnyPgColumn; orgPath: AnyPgColumn },
) {
	return check(
		name,
		sql`(${t.visibility} is null and ${t.orgPath} is null) or ${ORG_RANGE(t)}`,
	);
}
export const person = pgTable(
	"person",
	{
		personId: text("person_id").primaryKey(),
		...bio(),
	},
	(t) => [
		check(
			"person_education_ranked",
			sql`(${t.educationLevel}='')=(${t.educationRank} is null)`,
		),
		check(
			"person_graduation_year_valid_1",
			sql`${t.graduationYear} is null or ${t.graduationYear} between 1950 and 2100`,
		),
		readPolicy(
			"person_canonical_hr",
			sql`(${ALL} and ${POOL_ON}) or ${t.personId} in (select person_id from visible_employment)`,
		),
	],
);
const personKey = () =>
	text("person_id")
		.notNull()
		.references(() => person.personId, { onDelete: "cascade" });
export const personIdentity = pgTable(
	"person_identity",
	{
		personId: personKey(),
		kind: text("kind").notNull(),
		value: text("value").notNull(),
		...rangeOrHris(),
	},
	(t) => [
		uniqueIndex("person_identity_key").on(
			t.kind,
			t.value,
			t.personId,
			sql`coalesce(${t.visibility}, '')`,
			sql`coalesce(${t.orgPath}, '')`,
		),
		rangeOrHrisCheck("person_identity_range", t),
		// 人工拆分的两人允许共用联系方式，仅 HRIS 工号全局唯一。
		uniqueIndex("external_emp_identity")
			.on(t.value)
			.where(sql`${t.kind}='emp_id'`),
		index("identity_person").on(t.personId),
		readPolicy("identity_source", visibleWithSource("person_identity")),
	],
);
export const personEducation = pgTable(
	"person_education",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		personId: personKey(),
		visibility: text("visibility", { enum: PROFILE_VISIBILITIES }).notNull(),
		orgPath: text("org_path"),
		school: text("school").notNull().default(""),
		major: text("major").notNull().default(""),
		educationLevel: text("education_level").notNull().default(""),
		educationRank: integer("education_rank"),
		schoolTier: text("school_tier").notNull().default(""),
		overseasEducated: boolean("overseas_educated"),
		startDate: date("start_date"),
		endDate: date("end_date"),
		graduationYear: integer("graduation_year"),
	},
	(t) => [
		rangeCheck("person_education_range", t),
		check(
			"person_education_level_ranked_1",
			sql`(${t.educationLevel}='')=(${t.educationRank} is null)`,
		),
		check(
			"person_education_dates_ordered_1",
			sql`${t.startDate} is null or ${t.endDate} is null or ${t.endDate} >= ${t.startDate}`,
		),
		check(
			"person_education_grad_year_valid_1",
			sql`${t.graduationYear} is null or ${t.graduationYear} between 1950 and 2100`,
		),
		check(
			"person_education_has_content_1",
			sql`${t.school} <> '' or ${t.major} <> '' or ${t.educationLevel} <> ''`,
		),
		index("person_education_person").on(t.personId, t.graduationYear, t.id),
		readPolicy(
			"person_education_source",
			visibleWithSource("person_education"),
		),
	],
);
const job = () => ({
	curDept: text("cur_dept").notNull().default(""),
	curDeptPath: text("cur_dept_path").notNull().default(""),
	curTitle: text("cur_title").notNull().default(""),
	curSeqL1: text("cur_seq_l1").notNull().default(""),
	curSeqL2: text("cur_seq_l2").notNull().default(""),
	curSeqL3: text("cur_seq_l3").notNull().default(""),
	curLevel: text("cur_level").notNull().default(""),
	curLevelBand: text("cur_level_band").notNull().default(""),
	curLevelRank: integer("cur_level_rank"),
	hireDate: date("hire_date"),
	recruitment: text("recruitment").notNull().default(""),
});
export const employment = pgTable(
	"employment",
	{
		personId: personKey().primaryKey(),
		empId: text("emp_id").notNull().unique(),
		...job(),
	},
	(t) => [
		check(
			"employment_level_ranked",
			sql`(${t.curLevelBand}='')=(${t.curLevelRank} is null)`,
		),
		readPolicy(
			"employment_scope",
			sql`${t.personId} in (select person_id from visible_employment)`,
		),
	],
);
export const personTouch = pgTable(
	"person_touch",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		personId: personKey(),
		authorId: accountId("author_id"),
		touchedAt: date("touched_at"),
		intent: text("intent", { enum: TOUCH_INTENTS }),
		nextFollowUpAt: date("next_follow_up_at"),
		notes: text("notes").notNull().default(""),
		createdAt: created(),
	},
	(t) => [
		check(
			"person_touch_has_content",
			sql`${t.touchedAt} is not null or ${t.intent} is not null or ${t.nextFollowUpAt} is not null or ${t.notes} ~ '[^[:space:]]'`,
		),
		check("person_touch_notes_length", sql`char_length(${t.notes})<=2000`),
		check(
			"person_touch_intent_valid_1",
			sql`${t.intent} in (${enumValues(TOUCH_INTENTS)})`,
		),
		check(
			"person_touch_follow_up_order",
			sql`${t.nextFollowUpAt} >= ${t.touchedAt}`,
		),
		index("person_touch_person_date").on(t.personId, t.touchedAt, t.id),
		readPolicy(
			"person_touch_visible",
			visibleHistory(t.personId, POLICY_SCOPE),
		),
	],
);
export const personOwner = pgTable(
	"person_owner",
	{
		personId: personKey().primaryKey(),
		ownerId: text("owner_id")
			.notNull()
			.references(() => authUser.id),
		assignedAt: timestamp("assigned_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		index("person_owner_owner").on(t.ownerId, t.personId),
		readPolicy(
			"person_owner_visible",
			visibleHistory(t.personId, POLICY_SCOPE),
		),
	],
);
export const interviewProcess = pgTable(
	"interview_process",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		personId: personKey(),
		externalId: text("external_id").notNull(),
		...range(),
		capturedAt: date("captured_at"),
		recruitment: text("recruitment").notNull().default(""),
		jobTitle: text("job_title").notNull().default(""),
		jobSeqL1: text("job_seq_l1").notNull().default(""),
		jobSeqL2: text("job_seq_l2").notNull().default(""),
		targetLevel: text("target_level").notNull().default(""),
		appliedAt: date("applied_at"),
		endedAt: date("ended_at"),
		outcome: text("outcome").notNull().default(""),
		outcomeReason: text("outcome_reason").notNull().default(""),
		overallScore: text("overall_score").notNull().default(""),
		evaluationMissing: boolean("evaluation_missing").notNull().default(false),
	},
	(t) => [
		uniqueIndex("interview_process_person_external_range").on(
			t.personId,
			t.externalId,
			t.visibility,
			sql`coalesce(${t.orgPath}, '')`,
		),
		unique("interview_process_person_identity").on(t.id, t.personId),
		rangeCheck("interview_process_range", t),
		check(
			"interview_process_external_set_1",
			sql`btrim(${t.externalId}) <> ''`,
		),
		check(
			"interview_process_dates_ordered_1",
			sql`${t.appliedAt} is null or ${t.endedAt} is null or ${t.endedAt} >= ${t.appliedAt}`,
		),
		index("interview_process_person").on(
			t.personId,
			t.endedAt,
			t.appliedAt,
			t.id,
		),
		// 面评按导入时的可见范围单独授权：同一人另有全公司可见资料时，组织专属面评仍不外泄。
		readPolicy(
			"interview_process_visible",
			sql`${visibleHistory(t.personId, POLICY_SCOPE)} and ${rangeVisible("interview_process")}`,
		),
	],
);
export const interviewRound = pgTable(
	"interview_round",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		processId: integer("process_id").notNull(),
		personId: personKey(),
		roundNo: integer("round_no").notNull(),
		roundName: text("round_name").notNull().default(""),
		interviewedAt: date("interviewed_at"),
		result: text("result").notNull().default(""),
		roundScore: text("round_score").notNull().default(""),
		dimensionScores:
			jsonb("dimension_scores").$type<Record<string, string | number>>(),
		comment: text("comment").notNull().default(""),
		strengths: text("strengths").notNull().default(""),
		weaknesses: text("weaknesses").notNull().default(""),
		risks: text("risks").notNull().default(""),
	},
	(t) => [
		foreignKey({
			name: "interview_round_same_person",
			columns: [t.processId, t.personId],
			foreignColumns: [interviewProcess.id, interviewProcess.personId],
		}).onDelete("cascade"),
		unique("interview_round_order_1").on(t.processId, t.roundNo),
		check("interview_round_no_positive_1", sql`${t.roundNo} > 0`),
		index("interview_round_person").on(t.personId, t.processId, t.roundNo),
		readPolicy(
			"interview_round_visible",
			sql`${t.processId} in (select id from interview_process)`,
		),
	],
);
export const resumeFile = pgTable(
	"resume_file",
	{
		id: id(),
		sha256: text("sha256").notNull().unique(),
		sizeBytes: integer("size_bytes").notNull(),
		createdAt: created(),
	},
	(t) => [
		readPolicy(
			"file_scope",
			sql`${t.id} in (select resume_file_id from profile_source where resume_file_id is not null) or ${t.id} in (select file_id from resume_import where status in ('review','failed'))`,
		),
	],
);
export const profileSource = pgTable(
	"profile_source",
	{
		id: id(),
		seq: integer("seq").generatedAlwaysAsIdentity(),
		personId: personKey(),
		sourceKind: text("source_kind").notNull(),
		...rangeOrHris(),
		resumeFileId: text("resume_file_id").references(() => resumeFile.id),
		filename: text("filename"),
		createdBy: accountId("created_by"),
		capturedAt: timestamp("captured_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		recruitment: text("recruitment").notNull().default(""),
		// 外部资料（PDF/招聘批次）的个人档案与联系方式按可见范围隔离存在此处；HRIS 档案在 person 表。
		parsed: jsonb("parsed").$type<Resume>(),
	},
	(t) => [
		unique("profile_person_identity").on(t.id, t.personId),
		uniqueIndex("hris_profile_per_person")
			.on(t.personId)
			.where(sql`${t.sourceKind}='hris'`),
		uniqueIndex("recruiting_batch_profile_per_range")
			.on(t.personId, t.visibility, sql`coalesce(${t.orgPath}, '')`)
			.where(sql`${t.sourceKind}='recruiting_batch'`),
		uniqueIndex("profile_original_per_range")
			.on(
				t.resumeFileId,
				t.personId,
				t.visibility,
				sql`coalesce(${t.orgPath}, '')`,
			)
			.where(sql`${t.resumeFileId} is not null`),
		index("profile_versions").on(
			t.personId,
			t.visibility,
			t.orgPath,
			t.capturedAt,
		),
		rangeOrHrisCheck("profile_range", t),
		check(
			"profile_origin_3",
			sql`(${t.sourceKind}='hris' and ${t.visibility} is null and ${t.resumeFileId} is null and ${t.parsed} is null) or
	(${t.sourceKind}='pdf_resume' and ${t.visibility} is not null and ${t.resumeFileId} is not null and ${t.parsed} is not null and ${t.filename} is not null) or
	(${t.sourceKind}='recruiting_batch' and ${t.visibility} is not null and ${t.resumeFileId} is null and ${t.parsed} is not null)`,
		),
		readPolicy(
			"profile_scope",
			sql`${t.id} in (select id from visible_profile)`,
		),
	],
);
export const resumeImport = pgTable(
	"resume_import",
	{
		id: id(),
		...range(),
		ownerId: accountId("owner_id").notNull(),
		fileId: text("file_id").references(() => resumeFile.id),
		filename: text("filename").notNull(),
		createdAt: created(),
		status: text("status").notNull().default("queued"),
		draft: jsonb("draft").$type<Resume>(),
		touch: jsonb("touch").$type<Touch>(),
		personId: text("person_id").references(() => person.personId, {
			onDelete: "set null",
		}),
		message: text("message").notNull().default(""),
	},
	(t) => [
		index("resume_import_work")
			.on(t.createdAt, t.id)
			.where(sql`${t.status} in ('queued','processing')`),
		rangeCheck("resume_import_range", t),
		check(
			"resume_import_state_valid_2",
			sql`${t.status} in ('queued','processing','review','failed','added','duplicate','cancelled')`,
		),
		readPolicy(
			"import_owner_scope",
			sql`${POOL_ON} and ${t.ownerId}=${SCOPE} and exists(select from auth_user u where u.id=${SCOPE} and u.banned is not true and ${sql.raw(CAN_OPERATE_POOL)}
				and ${sql.raw(rangeVisibleTo("u.id", "resume_import.visibility", "resume_import.org_path"))})`,
		),
	],
);
const EDUCATION_LEVELS = sql`array[${sql
	.join(
		EDUCATION_LADDER.map((level) => sql`${level}`),
		sql`,`,
	)
	.inlineParams()}]`;
function profileGraduationYear(parsed: SQL) {
	return sql`case when (${parsed}->>'graduationYear') ~ '^[0-9]{4}$' then (${parsed}->>'graduationYear')::int end`;
}
function profileOverseas(parsed: SQL) {
	return sql`case ${parsed}->>'overseas' when 'true' then true when 'false' then false end`;
}
const CARDS = sql`with hr as (select * from employment where person_id in (${HR})),
	latest_profile as (select distinct on (src.person_id) src.id,src.person_id,src.parsed,src.recruitment from profile_source src
	where src.visibility is not null and ${rangeVisible("src")} order by src.person_id,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when h.person_id is not null then '在职员工' else '外部候选人' end as talent_type,
	case when h.person_id is null then coalesce(touch.intent,case when touch.last_touched_at is null then '未触达' else '已联系未明确' end) else '' end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and ${sql.raw(CAN_OPERATE_POOL)}
		and greatest(greatest(po.assigned_at::date, touch.last_touched_at) + 14, touch.next_follow_up_at) >= current_date
		then ${sql.raw(externalTo("u.id", "po.person_id"))}
		else false end as owner_protected,
	coalesce(j.company,'') as recent_company,coalesce(j.title,'') as recent_title,
	case when h.person_id is not null then p.name else d.parsed->>'name' end as name,
	case when h.person_id is not null then p.school else coalesce(d.parsed->>'school','') end as school,
	case when h.person_id is not null then p.major else coalesce(d.parsed->>'major','') end as major,
	case when h.person_id is not null then p.graduation_year else ${profileGraduationYear(sql`d.parsed`)} end as graduation_year,
	case when h.person_id is not null then p.education_level else coalesce(d.parsed->>'education','') end as education_level,
	case when h.person_id is not null then p.education_rank else array_position(${EDUCATION_LEVELS},d.parsed->>'education') end as education_rank,
	case when h.person_id is not null then p.school_tier else coalesce(d.parsed->>'schoolTier','') end as school_tier,
	case when h.person_id is not null then p.overseas_educated else ${profileOverseas(sql`d.parsed`)} end as overseas_educated,
	coalesce(h.cur_dept,'') as cur_dept,coalesce(h.cur_dept_path,'') as cur_dept_path,coalesce(h.cur_title,'') as cur_title,
	coalesce(h.cur_seq_l1,'') as cur_seq_l1,coalesce(h.cur_seq_l2,'') as cur_seq_l2,coalesce(h.cur_seq_l3,'') as cur_seq_l3,
	coalesce(h.cur_level,'') as cur_level,coalesce(h.cur_level_band,'') as cur_level_band,h.cur_level_rank,h.hire_date,
	case when h.person_id is not null then h.recruitment else coalesce(nullif(d.recruitment,''),d.parsed->>'recruitment','') end as recruitment
	from person p left join hr h using(person_id) left join latest_profile d using(person_id)
	left join person_owner po on ${POOL_ON} and h.person_id is null and po.person_id=p.person_id
	left join auth_user u on u.id=po.owner_id
	left join (select t.person_id,(array_agg(t.intent order by ${sql.raw(TOUCH_ORDER)}) filter(where t.intent is not null))[1] as intent,
	max(${sql.raw(TOUCH_DAY)}) as last_touched_at,(array_agg(t.next_follow_up_at order by ${sql.raw(TOUCH_ORDER)}))[1] as next_follow_up_at
	from person_touch t where ${POOL_ON} group by t.person_id) touch on h.person_id is null and touch.person_id=p.person_id
	left join lateral(select e.company,e.title from profile_experience pe join experience e on e.id=pe.experience_id
		where pe.profile_id=d.id and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true
	where h.person_id is not null or d.person_id is not null`;
export const personCard = pgView("person_card", {
	personId: text("person_id").notNull(),
	empId: text("emp_id"),
	touchIntent: text("touch_intent").notNull(),
	lastTouchedAt: date("last_touched_at"),
	nextFollowUpAt: date("next_follow_up_at"),
	ownerId: text("owner_id"),
	ownerName: text("owner_name").notNull(),
	ownerProtected: boolean("owner_protected").notNull(),
	talentType: text("talent_type").notNull(),
	recentCompany: text("recent_company").notNull(),
	recentTitle: text("recent_title").notNull(),
	...bio(),
	...job(),
}).as(CARDS);

export const experience = pgTable(
	"experience",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		personId: text("person_id")
			.notNull()
			.references(() => person.personId, { onDelete: "cascade" }),
		kind: text("kind", { enum: EXPERIENCE_KINDS }).notNull(),
		experienceType: text("experience_type", { enum: EXPERIENCE_TYPES })
			.notNull()
			.default("work"),
		unemployed: boolean("unemployed").notNull().default(false),
		startDate: date("start_date").notNull(),
		endDate: date("end_date"),
		company: text("company").notNull().default(""),
		department: text("department").notNull().default(""),
		departmentPath: text("department_path").notNull().default(""),
		companyMeta: jsonb("company_meta").$type<CompanyMeta>(),
		title: text("title").notNull().default(""),
		seqL1: text("seq_l1").notNull().default(""),
		seqL2: text("seq_l2").notNull().default(""),
		seqL3: text("seq_l3").notNull().default(""),
		seqInferredL1: text("seq_inferred_l1").notNull().default(""),
		seqInferredL2: text("seq_inferred_l2").notNull().default(""),
		level: text("level").notNull().default(""),
		description: text("description").notNull().default(""),
		months: integer("months").notNull(),
		contentKey: text("content_key")
			.notNull()
			.unique()
			.generatedAlwaysAs(
				sql`md5(person_id || E'\\x1f' || kind || E'\\x1f' || unemployed::text || E'\\x1f' || (start_date - date '1970-01-01')::text || E'\\x1f' || coalesce((end_date - date '1970-01-01')::text, '') || E'\\x1f' || company || E'\\x1f' || department || E'\\x1f' || department_path || E'\\x1f' || coalesce(company_meta::text, '') || E'\\x1f' || title || E'\\x1f' || seq_l1 || E'\\x1f' || seq_l2 || E'\\x1f' || seq_l3 || E'\\x1f' || level || E'\\x1f' || description || case when experience_type = 'work' then '' else E'\\x1f' || experience_type end)`,
			),
		extractVersion: integer("extract_version"),
		extractPromptHash: text("extract_prompt_hash"),
		extractContentHash: text("extract_content_hash"),
		extractFailed: boolean("extract_failed").notNull().default(false),
		alignVersion: integer("align_version"),
		alignPromptHash: text("align_prompt_hash"),
		alignCatalogHash: text("align_catalog_hash"),
		alignFailed: boolean("align_failed").notNull().default(false),
	},
	(t) => [
		check("experience_kind_valid", sql`${t.kind} in ('internal', 'external')`),
		check(
			"experience_type_valid_1",
			sql`${t.experienceType} in ('work', 'internship', 'project')`,
		),
		check(
			"experience_type_scope_1",
			sql`(${t.kind} = 'external' and not ${t.unemployed}) or ${t.experienceType} = 'work'`,
		),
		check(
			"experience_place_by_kind",
			sql`case ${t.kind} when 'internal' then ${t.company} = '' else ${t.department} = '' and ${t.departmentPath} = '' end`,
		),
		check(
			"experience_unemployed_external",
			sql`not ${t.unemployed} or ${t.kind} = 'external'`,
		),
		check(
			"experience_derive_versions_positive",
			sql`(${t.extractVersion} is null or ${t.extractVersion} > 0)
				and (${t.alignVersion} is null or ${t.alignVersion} > 0)`,
		),
		check("experience_months_positive", sql`${t.months} > 0`),
		check(
			"experience_dates_ordered",
			sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`,
		),
		index("experience_person").on(t.personId, t.startDate),
		unique("segment_person_identity").on(t.id, t.personId),
		readPolicy(
			"experience_in_scope",
			sql`(${ALL} and ${POOL_ON}) or ${t.id} in (select experience_id from visible_segment)`,
		),
	],
);

export const profileExperience = pgTable(
	"profile_experience",
	{
		profileId: text("profile_id").notNull(),
		personId: personKey(),
		experienceId: integer("experience_id").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.profileId, t.experienceId] }),
		index("profile_experience_segment").on(t.experienceId),
		foreignKey({
			name: "origin_same_person",
			columns: [t.profileId, t.personId],
			foreignColumns: [profileSource.id, profileSource.personId],
		}).onDelete("cascade"),
		foreignKey({
			name: "segment_same_person",
			columns: [t.experienceId, t.personId],
			foreignColumns: [experience.id, experience.personId],
		}).onDelete("cascade"),
		readPolicy(
			"origin_scope",
			sql`${t.profileId} in (select id from visible_profile)`,
		),
	],
);
export const sequenceCatalog = pgTable(
	"sequence_catalog",
	{
		seqL1: text("seq_l1").notNull(),
		seqL2: text("seq_l2").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.seqL1, t.seqL2] }),
		check(
			"sequence_catalog_names",
			sql`btrim(${t.seqL1}) <> '' and btrim(${t.seqL2}) <> ''`,
		),
	],
);

export type PersonCard = typeof personCard.$inferSelect;
export type Experience = typeof experience.$inferSelect;

const RECORD_KINDS = ["rating", "status"] as const;

export const recordStream = pgTable(
	"record_stream",
	{
		stream: text("stream").primaryKey(),
		kind: text("kind", { enum: RECORD_KINDS }).notNull(),
		label: text("label").notNull(),
		period: text("period").notNull().default(""),
		notes: text("notes").notNull().default(""),
	},
	(t) => [
		check("record_stream_kind_valid", sql`${t.kind} in ('rating', 'status')`),
	],
);

export const scale = pgTable(
	"scale",
	{
		stream: text("stream").notNull(),
		value: text("value").notNull(),
		rank: integer("rank").notNull(),
	},
	(t) => [primaryKey({ columns: [t.stream, t.value] })],
);

export const industry = pgTable("industry", {
	name: text("name").primaryKey(),
	parent: text("parent").references((): AnyPgColumn => industry.name, {
		onDelete: "cascade",
	}),
});

export const company = pgTable("company", {
	name: text("name").primaryKey(),
	groupName: text("group_name").notNull(),
	industries: text("industries").array().notNull(),
	mainIndustries: text("main_industries").array().notNull(),
	circles: text("circles").array().notNull(),
});

export const companyAlias = pgTable(
	"company_alias",
	{
		rawName: text("raw_name").primaryKey(),
		company: text("company")
			.notNull()
			.references(() => company.name, { onDelete: "cascade" }),
	},
	(t) => [index("company_alias_name_key").on(sql`lower(btrim(${t.rawName}))`)],
);

/** 只差大小写与首尾空白的写法里，唯一对到一家公司的才算数；与同步时认写法的规则一致。 */
const COMPANY_BY_NAME_KEY = `select lower(btrim(raw_name)) as name_key, min(company) as company
		from company_alias group by 1 having min(company) = max(company)`;

/** 单段经历的公司写法对到哪家：原样相等优先，其次按上面的规则。逐行探查，只用于按人取少量经历；整表读走经历目录视图。 */
export function companyOf(spelling: SQLWrapper) {
	return sql`coalesce(
		(select ca.company from company_alias ca where ca.raw_name = ${spelling}),
		(select min(ca.company) from company_alias ca
			where lower(btrim(ca.raw_name)) = lower(btrim(${spelling}))
			having min(ca.company) = max(ca.company)))`;
}

export const employeeRecord = pgTable(
	"employee_record",
	{
		personId: text("person_id")
			.notNull()
			.references(() => employment.personId, { onDelete: "cascade" }),
		stream: text("stream")
			.notNull()
			.references(() => recordStream.stream, { onDelete: "cascade" }),
		periodStart: date("period_start").notNull(),
		periodEnd: date("period_end"),
		value: text("value").notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.personId, t.stream, t.periodStart] }),
		check(
			"employee_record_period_ordered",
			sql`${t.periodEnd} is null or ${t.periodEnd} >= ${t.periodStart}`,
		),
		readPolicy(
			"employee_record_in_scope",
			sql`${t.personId} in (select person_id from visible_employment)`,
		),
	],
);

/** 检索沙箱只读视图：以属主身份执行并在视图内按 talent.scope 过滤，避免向 talent_query 暴露底层表。 */
export const catalog = pgSchema("catalog");

export const catalogPerson = catalog
	.view("person", {
		touch_intent: text("touch_intent"),
		last_touched_at: date("last_touched_at"),
		next_follow_up_at: date("next_follow_up_at"),
		talent_type: text("talent_type"),
		person_id: text("person_id"),
		level_band: text("level_band"),
		level_rank: integer("level_rank"),
		education: text("education"),
		education_rank: integer("education_rank"),
		school: text("school"),
		major: text("major"),
		graduation_year: integer("graduation_year"),
		school_tier: text("school_tier"),
		overseas: text("overseas"),
		recruitment: text("recruitment"),
		hire_date: date("hire_date"),
		cur_dept: text("cur_dept"),
		cur_seq_l1: text("cur_seq_l1"),
		cur_seq_l2: text("cur_seq_l2"),
		cur_seq_l3: text("cur_seq_l3"),
	})
	.as(sql`select person_id,talent_type,nullif(touch_intent,'') as touch_intent,last_touched_at,next_follow_up_at,
		nullif(cur_level_band, '') as level_band, cur_level_rank as level_rank,
		nullif(education_level, '') as education, education_rank,
		nullif(school, '') as school, nullif(major, '') as major, graduation_year,
		nullif(school_tier, '') as school_tier,
		case overseas_educated when true then '是' when false then '否' end as overseas,
		nullif(recruitment, '') as recruitment, hire_date,
		nullif(cur_dept, '') as cur_dept, nullif(cur_seq_l1, '') as cur_seq_l1,
		nullif(cur_seq_l2, '') as cur_seq_l2, nullif(cur_seq_l3, '') as cur_seq_l3
	from (${CARDS}) card`);

/**
 * 公司写法原样相等的优先（cx），否则不分大小写与首尾空白地对（cl），外部人才库新录入的写法不必等下一次同步。
 * 两条连接链各自独立、都是唯一键上的等值连接：查询不取公司列时规划器能把四个连接整个消掉，取时走哈希连接。
 * 合成一条链（连接条件里互相引用）或写成相关子查询，都会失去其中之一。
 */
export const catalogExperience = catalog
	.view("experience", {
		id: integer("id"),
		person_id: text("person_id"),
		kind: text("kind"),
		experience_type: text("experience_type"),
		start_date: date("start_date"),
		end_date: date("end_date"),
		months: integer("months"),
		company: text("company"),
		company_tag: text("company_tag"),
		company_nature: text("company_nature"),
		company_name: text("company_name"),
		company_group: text("company_group"),
		main_industries: text("main_industries").array(),
		industries: text("industries").array(),
		company_circles: text("company_circles").array(),
		department: text("department"),
		department_path: text("department_path"),
		title: text("title"),
		level: text("level"),
		seq_l1: text("seq_l1"),
		seq_l2: text("seq_l2"),
		skills: text("skills").array(),
	})
	.as(sql`select e.id, e.person_id, e.kind, e.experience_type, e.start_date, e.end_date, e.months,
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
	left join (${sql.raw(COMPANY_BY_NAME_KEY)}) loose
		on loose.name_key = lower(btrim(e.company)) and e.kind = 'external'
	left join company cl on cl.name = loose.company
	where not e.unemployed and ((${ALL} and ${POOL_ON}) or e.id in (${SEGMENTS}))`);

export const catalogRating = catalog
	.view("rating", {
		person_id: text("person_id"),
		stream: text("stream"),
		period_start: date("period_start"),
		period_end: date("period_end"),
		value: text("value"),
		value_rank: integer("value_rank"),
	})
	.as(sql`select r.person_id, r.stream, r.period_start, r.period_end, r.value,
		s.rank as value_rank
	from employee_record r
	join record_stream rs on rs.stream = r.stream and rs.kind = 'rating'
	left join scale s on s.stream = r.stream and s.value = r.value
	where r.person_id in (${HR})`);

export const catalogStatus = catalog
	.view("status", {
		person_id: text("person_id"),
		stream: text("stream"),
		value: text("value"),
		valid_from: date("valid_from"),
		valid_to: date("valid_to"),
	})
	.as(sql`select r.person_id, r.stream, r.value,
		r.period_start as valid_from, r.period_end as valid_to
	from employee_record r
	join record_stream rs on rs.stream = r.stream and rs.kind = 'status'
	where r.person_id in (${HR})`);

export const catalogTouch = catalog
	.view("touch", {
		person_id: text("person_id"),
		touched_at: date("touched_at"),
		intent: text("intent"),
		next_follow_up_at: date("next_follow_up_at"),
		notes: text("notes"),
	})
	.as(sql`select t.person_id, ${sql.raw(TOUCH_DAY)} as touched_at, t.intent, t.next_follow_up_at, nullif(btrim(t.notes), '') as notes
 from person_touch t where t.person_id in (${EXTERNAL_PEOPLE}) and t.person_id not in (${HR})`);

export const catalogScale = catalog
	.view("scale", {
		stream: text("stream"),
		value: text("value"),
		rank: integer("rank"),
	})
	.as(sql`select stream, value, rank from scale`);

export const catalogEducation = catalog
	.view("education", {
		person_id: text("person_id"),
		education: text("education"),
		education_rank: integer("education_rank"),
		school: text("school"),
		major: text("major"),
		school_tier: text("school_tier"),
		overseas: text("overseas"),
		graduation_year: integer("graduation_year"),
		start_date: date("start_date"),
		end_date: date("end_date"),
	})
	.as(sql`with stages as (
		select pe.person_id, pe.visibility, pe.org_path, pe.education_level, pe.education_rank, pe.school, pe.major,
			pe.school_tier, pe.overseas_educated, pe.graduation_year, pe.start_date, pe.end_date
		from person_education pe where ${rangeVisible("pe")}
	), latest as (
		select distinct on (src.person_id, src.visibility, src.org_path) src.person_id, src.visibility, src.org_path, src.parsed
		from profile_source src where src.visibility is not null and ${rangeVisible("src")}
		order by src.person_id, src.visibility, src.org_path, src.captured_at desc, src.seq desc
	), summaries as (
		select person_id, null::text as visibility, null::text as org_path, education_level, education_rank, school, major,
			school_tier, overseas_educated, graduation_year from person where person_id in (${HR})
		union all
		select person_id, visibility, org_path, coalesce(parsed->>'education',''),
			array_position(${EDUCATION_LEVELS}, parsed->>'education'),
			coalesce(parsed->>'school',''), coalesce(parsed->>'major',''), parsed->>'schoolTier',
			${profileOverseas(sql`parsed`)},
			${profileGraduationYear(sql`parsed`)}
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
	group by person_id, school, major, education_level, graduation_year, start_date, end_date`);

export const ROUND_HAS_EVALUATION = `concat_ws('', ir.comment, ir.strengths, ir.weaknesses, ir.risks, ir.round_score) ~ '[^[:space:]]'
	or exists (select from jsonb_each_text(ir.dimension_scores) d where d.value ~ '[^[:space:]]')`;

export const catalogInterview = catalog
	.view("interview", {
		id: integer("id"),
		person_id: text("person_id"),
		recruitment: text("recruitment"),
		job_title: text("job_title"),
		job_seq_l1: text("job_seq_l1"),
		job_seq_l2: text("job_seq_l2"),
		target_level: text("target_level"),
		applied_at: date("applied_at"),
		ended_at: date("ended_at"),
		outcome: text("outcome"),
		outcome_reason: text("outcome_reason"),
		overall_score: text("overall_score"),
		round_count: integer("round_count"),
		has_evaluation: text("has_evaluation"),
		evaluation_missing: text("evaluation_missing"),
		summary_text: text("summary_text"),
	})
	.as(sql`select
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
				${sql.raw(ROUND_HAS_EVALUATION)}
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
	where ${visibleHistory(sql`ip.person_id`, CATALOG_SCOPE)} and ${rangeVisible("ip")}`);

export const catalogInterviewRound = catalog
	.view("interview_round", {
		process_id: integer("process_id"),
		person_id: text("person_id"),
		job_title: text("job_title"),
		target_level: text("target_level"),
		round_no: integer("round_no"),
		round_name: text("round_name"),
		interviewed_at: date("interviewed_at"),
		result: text("result"),
		round_score: text("round_score"),
		comment: text("comment"),
		strengths: text("strengths"),
		weaknesses: text("weaknesses"),
		risks: text("risks"),
	})
	.as(sql`select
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
	where ${visibleHistory(sql`ip.person_id`, CATALOG_SCOPE)} and ${rangeVisible("ip")}`);

export const CATALOG_VIEWS = [
	catalogPerson,
	catalogExperience,
	catalogEducation,
	catalogRating,
	catalogStatus,
	catalogScale,
	catalogTouch,
	catalogInterview,
	catalogInterviewRound,
] as const;

/** 定义中内嵌 talent.modules 门控的视图，供启动读取与部署体检统一核验视图完整性。 */
export const MODULE_GATED_PUBLIC_VIEWS = [
	scopeMember,
	visibleProfile,
	visibleSegment,
	personCard,
] as const;
export const MODULE_GATED_CATALOG_VIEWS = [
	catalogPerson,
	catalogExperience,
	catalogEducation,
	catalogTouch,
	catalogInterview,
	catalogInterviewRound,
] as const;

/** 向量维度唯一定义；修改维度须同步更换 EMBED_SPACE_ID。 */
export const EMBED_DIM = 1024;

/** 以 text_sha 建主键，避免长文本超出 Postgres btree 索引上限。 */
export const embeddingCache = pgTable(
	"embedding_cache",
	{
		spaceId: text("space_id").notNull(),
		model: text("model").notNull(),
		textSha: text("text_sha").notNull(),
		embedding: real("embedding").array().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.spaceId, t.model, t.textSha] }),
		check(
			"embedding_cache_dim",
			sql`array_ndims(${t.embedding}) = 1
				and cardinality(${t.embedding}) = ${sql.raw(String(EMBED_DIM))}`,
		),
	],
);

export const completionCache = pgTable(
	"completion_cache",
	{
		identity: text("identity").notNull(),
		textSha: text("text_sha").notNull(),
		payload: jsonb("payload").notNull(),
	},
	(t) => [primaryKey({ columns: [t.identity, t.textSha] })],
);

export const deriveRequest = pgTable(
	"derive_request",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		standard: text("standard").notNull(),
		inputKey: text("input_key").notNull(),
		experienceId: integer("experience_id").references(() => experience.id, {
			onDelete: "set null",
		}),
		result: jsonb("result"),
		failed: boolean("failed").notNull().default(false),
	},
	(t) => [
		unique().on(t.standard, t.inputKey),
		index("derive_request_experience").on(t.experienceId),
		index("derive_request_pending")
			.on(t.standard, t.id)
			.where(sql`${t.result} is null and not ${t.failed}`),
		check(
			"derive_request_result_or_failure",
			sql`${t.result} is null or not ${t.failed}`,
		),
	],
);

export const deriveSchedule = pgTable(
	"derive_schedule",
	{
		kind: text("kind").primaryKey(),
		enabled: boolean("enabled").notNull(),
	},
	(t) => [check("derive_schedule_kind_derive", sql`${t.kind} = 'derive'`)],
);

/** person_ids 不建外键，确保人员删除后审计仍可按编号追溯。 */
export const auditEvent = pgTable(
	"audit_event",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
		userId: text("user_id").references(() => authUser.id),
		action: text("action", { enum: AUDIT_ACTIONS }).notNull(),
		personIds: text("person_ids").array(),
		text: text("text"),
		accountId: text("account_id").references(() => authUser.id),
	},
	(t) => [
		index("audit_event_operations")
			.on(t.id)
			.where(sql`${t.userId} is not null`),
		index("audit_event_people").using("gin", t.personIds),
		index("audit_event_action").on(t.action, t.id.desc().nullsFirst()),
		check(
			"audit_event_actor_subject_v2",
			sql`
		(${t.userId} is null) = (${t.action} = 'derive-read') and
		case
			when ${t.action} in (${enumValues(PEOPLE_ACTIONS)}) then
				coalesce(cardinality(${t.personIds}),0) > 0 and array_position(${t.personIds}, null) is null and
				${t.text} is null and ${t.accountId} is null
			when ${t.action} = 'search' then ${t.text} is not null and ${t.personIds} is null and ${t.accountId} is null
			when ${t.action} in (${enumValues(ACCOUNT_ACTIONS)}) then
				${t.accountId} is not null and ${t.text} is null and ${t.personIds} is null
			when ${t.action} in (${enumValues(TASK_ACTIONS)})
				then num_nonnulls(${t.text}, ${t.personIds}, ${t.accountId}) = 0
			when ${t.action} = 'workspace-op' then
				${t.text} is not null and ${t.accountId} is null and
				(${t.personIds} is null or (cardinality(${t.personIds}) > 0 and array_position(${t.personIds}, null) is null))
			else false end`,
		),
	],
);

export const taskRun = pgTable(
	"task_run",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		kind: text("kind", { enum: TASK_KINDS }).notNull(),
		trigger: text("trigger", { enum: TASK_TRIGGERS }),
		processed: integer("processed"),
		requestEventId: integer("request_event_id")
			.unique()
			.references(() => auditEvent.id),
		source: text("source").notNull().default(""),
		startedAt: timestamp("started_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		finishedAt: timestamp("finished_at", { withTimezone: true }),
		log: text("log").array().notNull(),
		/** 成功与异常中断均为 null；中断态结合 finished_at 为空及会话锁状态判定。 */
		error: text("error"),
	},
	(t) => [
		// 与查询里的 desc 同为 NULLS FIRST，规划器才会用它免排序。
		index("task_run_kind_recent").on(
			t.kind,
			t.startedAt.desc().nullsFirst(),
			t.id.desc().nullsFirst(),
		),
		check(
			"task_run_request_origin",
			sql`
		(${t.trigger} is null or ${t.trigger} in (${enumValues(TASK_TRIGGERS)})) and
		(${t.requestEventId} is not null) = (${t.trigger} is not distinct from 'admin')
	`,
		),
		check(
			"task_run_segment_count",
			sql`${t.processed} is null or (${t.kind} = 'derive' and ${t.processed} >= 0)`,
		),
	],
);

export const term = pgTable(
	"term",
	{
		word: text("word").primaryKey(),
		canonical: text("canonical").notNull(),
		aliasSentBack: boolean("alias_sent_back").notNull().default(false),
		parent: text("parent").references((): AnyPgColumn => term.word),
		excluded: boolean("excluded").notNull().default(false),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
	},
	(t) => [
		index("term_canonical").on(t.canonical),
		index("term_parent").on(t.parent),
		check(
			"term_parent_on_canonical",
			sql`${t.parent} is null or (${t.canonical} = ${t.word} and ${t.parent} <> ${t.word})`,
		),
		check(
			"term_excluded_alone",
			sql`not ${t.excluded} or (${t.canonical} = ${t.word} and ${t.parent} is null)`,
		),
	],
);

export const reviewWord = pgTable(
	"review_word",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		guideIdentity: text("guide_identity").notNull(),
		word: text("word").notNull().unique(),
		people: integer("people").notNull(),
		near: jsonb("near").$type<{ word: string; people: number }[]>().notNull(),
		collectedAt: timestamp("collected_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		judge: text("judge"),
		judgment: jsonb("judgment"),
	},
	(t) => [
		check(
			"review_word_judged",
			sql`(${t.judge} is null) = (${t.judgment} is null)`,
		),
	],
);

export const SHORT_ROUTES = [
	"skill",
	"title",
] as const satisfies readonly Route[];

/** 长原文可能超出 Postgres btree 索引上限，用 md5(text) 保证唯一并用 hash 索引查等值。 */
export const phrase = pgTable(
	"phrase",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		text: text("text").notNull(),
		textKey: text("text_key")
			.notNull()
			.unique()
			.generatedAlwaysAs(sql`md5(text)`),
	},
	(t) => [index("phrase_text").using("hash", t.text)],
);

export const experiencePhrase = pgTable(
	"experience_phrase",
	{
		experienceId: integer("experience_id")
			.notNull()
			.references(() => experience.id, { onDelete: "cascade" }),
		route: text("route", { enum: ROUTES }).notNull(),
		phraseId: integer("phrase_id")
			.notNull()
			.references(() => phrase.id, { onDelete: "cascade" }),
		engagement: text("engagement", { enum: ENGAGEMENTS }),
	},
	(t) => [
		primaryKey({ columns: [t.experienceId, t.route, t.phraseId] }),
		index("experience_phrase_phrase").on(t.phraseId),
		check(
			"experience_phrase_route_valid_8",
			sql`${t.route} in ('role', 'title', 'description', 'skill')`,
		),
		check(
			"experience_phrase_engagement_valid_1",
			sql`${t.engagement} in ('主导', '做过', '提到')`,
		),
		// 复用 experience 表的 RLS 策略：子查询受 experience 行级安全约束。
		pgPolicy("experience_phrase_in_scope", {
			for: "select",
			to: "public",
			using: sql`${t.experienceId} in (select id from experience)`,
		}),
	],
);

export const termInUse = pgView("term_in_use", {
	word: text("word").notNull(),
	people: integer("people").notNull(),
	writers: integer("writers").notNull(),
})
	// securityInvoker 使视图受调用方 RLS 约束：业务请求仅统计可见范围人数，属主（整理任务）统计全库。
	.with({ securityInvoker: true })
	.as(
		sql`with recursive written as (
			select distinct p.text as word, coalesce(t.canonical, p.text) as head, e.person_id
			from experience_phrase ep
			join phrase p on p.id = ep.phrase_id
			join experience e on e.id = ep.experience_id and not e.unemployed
			left join term t on t.word = p.text
			where ep.route in (${sql.raw(SHORT_ROUTES.map((route) => `'${route}'`).join(", "))})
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
		select word, writers, writers from own where word <> head`,
	);

export const searchTurn = pgTable(
	"search_turn",
	{
		id: text("id").primaryKey(),
		ownerId: text("owner_id")
			.notNull()
			.references(() => authUser.id),
		rootTurnId: text("root_turn_id").notNull(),
		parentTurnId: text("parent_turn_id").unique("search_turn_line"),
		rawText: text("raw_text"),
		spec: jsonb("spec").$type<SearchSpec>(),
		notes: jsonb("notes").$type<TurnNotes>(),
		trace: jsonb("trace").$type<TraceStep[]>(),
		/** 自然语言编译 ID；重试时更换，写入步骤与结果须校验一致以防旧任务覆盖。 */
		attempt: text("attempt"),
		attemptStartedAt: timestamp("attempt_started_at", {
			withTimezone: true,
		}),
		attemptFault: text("attempt_fault"),
		attemptDone: boolean("attempt_done").notNull().default(false),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		check(
			"search_turn_state",
			sql`${t.spec} is not null or ${t.rawText} is not null`,
		),
		unique("search_turn_owner").on(t.id, t.ownerId),
		// 复合外键约束整条链与链头共享同一 owner_id，禁止跨账号挂载。
		foreignKey({
			name: "search_turn_chain",
			columns: [t.rootTurnId, t.ownerId],
			foreignColumns: [t.id, t.ownerId],
		}).onDelete("cascade"),
		foreignKey({
			name: "search_turn_parent",
			columns: [t.parentTurnId],
			foreignColumns: [t.id],
		}).onDelete("cascade"),
		check(
			"search_turn_notes",
			sql`${t.notes} is null or ${t.spec} is not null`,
		),
		check(
			"search_turn_attempt",
			sql`(${t.rawText} is null or ${t.attempt} is not null)
				and (${t.attempt} is null) = (${t.attemptStartedAt} is null)
				and (${t.attempt} is null) = (${t.trace} is null)`,
		),
		check(
			"search_turn_compile_done",
			sql`case when ${t.rawText} is null
				then ${t.attempt} is null and not ${t.attemptDone}
				else ${t.attemptDone} = (${t.spec} is not null) end`,
		),
		check(
			"search_turn_failed",
			sql`${t.attemptFault} is null
				or (${t.attempt} is not null and not ${t.attemptDone})`,
		),
		index("search_turn_root").on(t.rootTurnId),
		index("search_turn_recent").on(t.ownerId, t.createdAt),
	],
);

export type SearchTurn = typeof searchTurn.$inferSelect;

export const experienceVerdict = pgTable(
	"experience_verdict",
	{
		rubricVersion: text("rubric_version").notNull(),
		criterionKey: text("criterion_key").notNull(),
		content: text("content").notNull(),
		verdict: text("verdict", {
			enum: ["fit", "borderline", "unfit"],
		}).notNull(),
		matchScore: integer("match_score"),
		quote: text("quote"),
		reason: text("reason"),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.rubricVersion, t.criterionKey, t.content] }),
		check(
			"experience_verdict_tri_state_v1",
			sql`${t.verdict} in ('fit','borderline','unfit')
				and (${t.matchScore} is null or (${t.verdict} in ('fit','borderline') and ${t.matchScore} between 1 and 100))
				and (${t.quote} is null or (${t.verdict} in ('fit','borderline') and char_length(${t.quote}) <= 160))
				and (${t.reason} is null or char_length(${t.reason}) <= 120)`,
		),
	],
);

export const sourcingList = pgTable(
	"sourcing_list",
	{
		id: text("id").primaryKey(),
		ownerId: text("owner_id")
			.notNull()
			.references(() => authUser.id),
		name: text("name").notNull(),
		brief: text("brief").notNull().default(""),
		status: text("status", { enum: LIST_STATUSES }).notNull().default("active"),
		visibility: text("visibility", { enum: LIST_VISIBILITIES })
			.notNull()
			.default("private"),
		orgPath: text("org_path"),
		searchRootId: text("search_root_id").references(() => searchTurn.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		index("sourcing_list_owner").on(t.ownerId, t.status),
		check(
			"sourcing_list_fields",
			sql`name = btrim(name) and char_length(name) between 1 and 80 and char_length(brief) <= 1000 and status in (${enumValues(LIST_STATUSES)})`,
		),
		check(
			"sourcing_list_visibility_org_1",
			sql`(${t.visibility}='private' and ${t.orgPath} is null) or (${t.visibility}='org' and ${t.orgPath} is not null and btrim(${t.orgPath})<>'')`,
		),
		readPolicy(
			"sourcing_list_visible",
			sql`${SOURCING_ON} and (${ALL} or exists(select from auth_user u where u.id = ${SCOPE} and u.banned is not true and (u.id = ${t.ownerId} or (${t.visibility} = 'org' and exists(select from account_scope s where s.user_id=u.id and starts_with(${t.orgPath} || ${SEPARATOR}, s.org_path || ${SEPARATOR}))))))`,
		),
	],
);
export const sourcingListMember = pgTable(
	"sourcing_list_member",
	{
		listId: text("list_id")
			.notNull()
			.references(() => sourcingList.id, { onDelete: "cascade" }),
		personId: text("person_id")
			.notNull()
			.references(() => person.personId, { onDelete: "cascade" }),
		updatedBy: accountId("updated_by", "set null"),
		stage: text("stage", { enum: MEMBER_STAGES }).notNull().default("待评估"),
		note: text("note").notNull().default(""),
		addedAt: timestamp("added_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.listId, t.personId] }),
		index("sourcing_list_member_person").on(t.personId),
		check("sourcing_note_length", sql`char_length(note) <= 500`),
		check(
			"sourcing_member_stage_valid_2",
			sql`${t.stage} in (${enumValues(MEMBER_STAGES)})`,
		),
		readPolicy(
			"sourcing_member_visible",
			sql`${t.listId} in (select id from sourcing_list) and ${t.personId} in (select person_id from visible_employment union all ${POLICY_SCOPE.external})`,
		),
	],
);

export const copilotSession = pgTable(
	"copilot_session",
	{
		id: id(),
		ownerId: text("owner_id")
			.notNull()
			.references(() => authUser.id, { onDelete: "cascade" }),
		title: text("title").notNull().default(""),
		searchRootId: text("search_root_id").references(() => searchTurn.id, {
			onDelete: "set null",
		}),
		createdAt: created(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		readPolicy(
			"copilot_session_private",
			sql`${sql.raw(moduleEnabledSql("copilot"))} and ${t.ownerId} = ${SCOPE}`,
		),
		index("copilot_session_recent").on(t.ownerId, t.updatedAt),
		check("copilot_session_title_length", sql`char_length(${t.title}) <= 200`),
	],
);
export const copilotMessage = pgTable(
	"copilot_message",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		sessionId: text("session_id")
			.notNull()
			.references(() => copilotSession.id, { onDelete: "cascade" }),
		role: text("role", { enum: ["user", "assistant"] }).notNull(),
		text: text("text").notNull(),
		status: text("status", { enum: ["running", "done", "stopped", "failed"] })
			.notNull()
			.default("done"),
		activities: jsonb("activities").$type<CopilotActivity[]>(),
		proposal: jsonb("proposal").$type<CopilotStoredProposal>(),
		searches: jsonb("searches").$type<CopilotSearch[]>(),
		createdAt: created(),
	},
	(t) => [
		readPolicy(
			"copilot_message_private",
			sql`${t.sessionId} in (select id from copilot_session)`,
		),
		index("copilot_message_order").on(t.sessionId, t.id),
		uniqueIndex("copilot_message_one_running")
			.on(t.sessionId)
			.where(sql`status='running'`),
		check(
			"copilot_message_status_1",
			sql`${t.status} in ('running','done','stopped','failed')`,
		),
		check("copilot_message_role", sql`${t.role} in ('user','assistant')`),
	],
);

export const SCOPED_TABLES = [
	copilotSession,
	copilotMessage,
	sourcingList,
	sourcingListMember,
	personTouch,
	personOwner,
	interviewProcess,
	interviewRound,
	resumeImport,
	person,
	personIdentity,
	personEducation,
	employment,
	resumeFile,
	profileSource,
	profileExperience,
	experience,
	employeeRecord,
	experiencePhrase,
] as const;
