import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	bigint,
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
	text,
	timestamp,
	unique,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import {
	ACCOUNT_ACTIONS,
	AUDIT_ACTIONS,
	AUDIT_CHANNELS,
	AUDIT_RESOURCES,
	PEOPLE_ACTIONS,
	RESOURCE_VIEW_ACTIONS,
	SYSTEM_IMPORT_ACTIONS,
	TASK_ACTIONS,
} from "#/kernel/audit";
import { POOL_ACCESS, TOKEN_NAME_MAX, TOKEN_SCOPES } from "#/kernel/auth";
import { ENGAGEMENTS } from "#/kernel/engagement";
import {
	type CompanyMeta,
	DICTIONARY_ROUTES,
	EXPERIENCE_KINDS,
	EXPERIENCE_TYPES,
	type Route,
} from "#/kernel/experience";
import type { Resume } from "#/kernel/resume";
import { OWNED_RUN_KINDS, RUN_KINDS, RUN_STATUSES } from "#/kernel/run";
import type { TurnNotes } from "#/kernel/search/intent";
import type { SearchSpec } from "#/kernel/search/query";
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
	CommitReceipt,
	CopilotActivity,
	CopilotRef,
	CopilotSearch,
	CopilotStoredProposal,
} from "#/kernel/workspace-ops";
import {
	CAN_OPERATE_POOL,
	CAN_READ_POOL,
	externalTo,
	isAdminSql,
	moduleEnabledSql,
	orgContains,
	orgVisibleToViewer,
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

const SCOPE_SETTING = "current_setting('talent.scope', true)";
const SCOPE = sql.raw(SCOPE_SETTING);
const ALL = sql`${SCOPE} = '*'`;
/** 外部人才库与寻访清单未启用时，即使全部范围也读不到对应数据；切换形态无需改库。 */
const POOL_ON = sql.raw(moduleEnabledSql("pool"));
const SOURCING_ON = sql.raw(moduleEnabledSql("sourcing"));
const COPILOT_ON = sql.raw(moduleEnabledSql("copilot"));
const VIEWER_ACTIVE = sql`exists(select from auth_user u where u.id=${SCOPE} and u.banned is not true)`;
const READS_EXTERNAL = sql`exists(select from auth_user u where u.id=${SCOPE} and u.banned is not true and ${sql.raw(CAN_READ_POOL)})`;
/**
 * 一份资料对当前查看者是否可见，全库只此一处定义；row 为 profile_source 的表名或别名。
 * 人事资料按任职组织落在账号数据范围内；外部资料按其可见范围，且须启用并开通外部人才库。
 */
function hrisVisible(row: string) {
	return sql`(${ALL} or (${VIEWER_ACTIVE} and ${sql.raw(orgVisibleToViewer(SCOPE_SETTING, `${row}.org_path`))}))`;
}
function externalVisible(row: string) {
	return sql`(${POOL_ON} and (${ALL} or (${READS_EXTERNAL} and ${sql.raw(rangeVisibleToViewer(SCOPE_SETTING, `${row}.visibility`, `${row}.org_path`))})))`;
}
function sourceVisible(row: string) {
	const kind = sql.raw(`${row}.source_kind`);
	return sql`((${kind}='hris' and ${hrisVisible(row)}) or (${kind}<>'hris' and ${externalVisible(row)}))`;
}
/**
 * 检索目录里「这一行所属的资料可见」。全部范围且外部人才库开着时一切可见，单列为 OR 的一支：
 * 省掉逐行查资料；也免得规划器把范围条件当成筛掉绝大多数行的半连接，把按人关联名片排成逐行重算整张视图。
 */
function ownedByVisibleSource(sourceId: string) {
	return sql`((${ALL} and ${POOL_ON}) or ${sql.raw(sourceId)} in (select src.id from profile_source src where ${sourceVisible("src")}))`;
}
const VISIBLE_SOURCES = sql`select src.id, src.person_id, src.source_kind from profile_source src where ${sourceVisible("src")}`;
const VISIBLE_EMPLOYEES = sql`select src.person_id from profile_source src where src.source_kind='hris' and ${hrisVisible("src")}`;
const VISIBLE_EXTERNAL_PEOPLE = sql`select src.person_id from profile_source src where src.source_kind<>'hris' and ${externalVisible("src")}`;
function readPolicy(name: string, using: SQL) {
	return pgPolicy(name, { for: "select", to: "public", using });
}
/** 事实行随所属资料可见；策略里的 visible_source 以属主身份按当前查看者过滤。 */
function sourcePolicy(name: string, t: { sourceId: AnyPgColumn }) {
	return readPolicy(
		name,
		sql`${t.sourceId} in (select id from visible_source)`,
	);
}
/** 联系与跟进归属：有可见外部资料的人；只见其人事资料时须另开通外部人才库。 */
function historyPolicy(name: string, t: { personId: AnyPgColumn }) {
	return readPolicy(
		name,
		sql`${POOL_ON} and ${t.personId} in (select v.person_id from visible_source v
			where v.source_kind<>'hris' or ${ALL} or ${READS_EXTERNAL})`,
	);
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
}).as(sql`select s.user_id,src.person_id from account_scope s join auth_user u on u.id=s.user_id and u.banned is not true
	join profile_source src on src.source_kind='hris' and ${sql.raw(orgContains("s.org_path", "src.org_path"))}
	where ${ALL} or s.user_id=${SCOPE}
	union select u.id,src.person_id from auth_user u join profile_source src
	on src.source_kind<>'hris' and ${sql.raw(rangeVisibleTo("u.id", "src.visibility", "src.org_path"))}
	where ${POOL_ON} and u.banned is not true and ${sql.raw(CAN_READ_POOL)} and (${ALL} or u.id=${SCOPE})`);
/** 当前查看者可见的资料；各事实表的读取策略都从它派生。 */
export const visibleSource = pgView("visible_source", {
	id: text("id").notNull(),
	person_id: text("person_id").notNull(),
	source_kind: text("source_kind").notNull(),
}).as(VISIBLE_SOURCES);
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
	recruitment: text("recruitment").notNull().default(""),
});
const ORG_RANGE = (t: { visibility: AnyPgColumn; orgPath: AnyPgColumn }) =>
	sql`(${t.visibility}='public' and ${t.orgPath} is null) or
	(${t.visibility}='org' and ${t.orgPath} is not null and btrim(${t.orgPath})<>'')`;
/** 人只是身份锚点，档案都在各份资料上。 */
export const person = pgTable(
	"person",
	{
		personId: text("person_id").primaryKey(),
		// 全公司口径的在职标记：看不到其人事资料的账号也据此不把在职员工当外部候选人跟进。
		isEmployee: boolean("is_employee").notNull().default(false),
	},
	(t) => [
		readPolicy(
			"person_visible",
			sql`${t.personId} in (select person_id from visible_source)`,
		),
	],
);
const personKey = () =>
	text("person_id")
		.notNull()
		.references(() => person.personId, { onDelete: "cascade" });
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
export const SOURCE_KINDS = ["hris", "pdf_resume", "recruiting_batch"] as const;
/**
 * 人事同步、PDF 简历与招聘批次是地位相同的资料：各带一份规整的档案与可见范围，名下的事实行随它删除。
 * 外部资料在同一人同一可见范围内只有最新一版 active，经历、教育与联系方式身份只为它建立。
 */
export const profileSource = pgTable(
	"profile_source",
	{
		id: id(),
		seq: integer("seq").generatedAlwaysAsIdentity(),
		personId: personKey(),
		sourceKind: text("source_kind", { enum: SOURCE_KINDS }).notNull(),
		// 人事资料恒为 org，org_path 是任职组织，没有组织时为空串：只对全部范围可见。
		visibility: text("visibility", { enum: PROFILE_VISIBILITIES }).notNull(),
		orgPath: text("org_path"),
		active: boolean("active").notNull(),
		batchKey: text("batch_key"),
		resumeFileId: text("resume_file_id").references(() => resumeFile.id),
		filename: text("filename"),
		createdBy: accountId("created_by"),
		capturedAt: timestamp("captured_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		capturedDay: date("captured_day").notNull(),
		...bio(),
		contacts: jsonb("contacts").$type<Resume["contacts"]>(),
		// 外部资料的结构化原文，回退到这一版时据此重建经历与教育。
		parsed: jsonb("parsed").$type<Resume>(),
	},
	(t) => [
		unique("profile_person_identity").on(t.id, t.personId),
		uniqueIndex("hris_profile_per_person")
			.on(t.personId)
			.where(sql`${t.sourceKind}='hris'`),
		uniqueIndex("recruiting_batch_per_key")
			.on(t.personId, t.visibility, sql`coalesce(${t.orgPath}, '')`, t.batchKey)
			.where(sql`${t.sourceKind}='recruiting_batch'`),
		uniqueIndex("profile_original_per_range")
			.on(
				t.resumeFileId,
				t.personId,
				t.visibility,
				sql`coalesce(${t.orgPath}, '')`,
			)
			.where(sql`${t.resumeFileId} is not null`),
		uniqueIndex("active_external_per_range")
			.on(t.personId, t.visibility, sql`coalesce(${t.orgPath}, '')`)
			.where(sql`${t.active} and ${t.sourceKind}<>'hris'`),
		index("profile_versions").on(
			t.personId,
			t.visibility,
			t.orgPath,
			t.capturedAt,
		),
		check(
			"profile_range_1",
			sql`case when ${t.sourceKind}='hris' then ${t.visibility}='org' and ${t.orgPath} is not null else ${ORG_RANGE(t)} end`,
		),
		check(
			"profile_origin_4",
			sql`(${t.sourceKind}='hris' and ${t.active} and ${t.resumeFileId} is null and ${t.batchKey} is null and ${t.parsed} is null and ${t.contacts} is null) or
	(${t.sourceKind}='pdf_resume' and ${t.resumeFileId} is not null and ${t.batchKey} is null and ${t.parsed} is not null and ${t.contacts} is not null and ${t.filename} is not null) or
	(${t.sourceKind}='recruiting_batch' and ${t.resumeFileId} is null and ${t.batchKey} is not null and ${t.parsed} is not null and ${t.contacts} is not null)`,
		),
		check(
			"profile_education_ranked",
			sql`(${t.educationLevel}='')=(${t.educationRank} is null)`,
		),
		check(
			"profile_graduation_year_valid",
			sql`${t.graduationYear} is null or ${t.graduationYear} between 1950 and 2100`,
		),
		readPolicy(
			"profile_scope",
			sql`${t.id} in (select id from visible_source)`,
		),
	],
);
/** 事实行只属于一份资料：person_id 与资料上的一致由复合外键保证，资料删除时级联清掉。 */
const owned = () => ({
	sourceId: text("source_id").notNull(),
	personId: text("person_id").notNull(),
});
function ownedBy(
	name: string,
	t: { sourceId: AnyPgColumn; personId: AnyPgColumn },
) {
	return foreignKey({
		name,
		columns: [t.sourceId, t.personId],
		foreignColumns: [profileSource.id, profileSource.personId],
	}).onDelete("cascade");
}
export const personIdentity = pgTable(
	"person_identity",
	{
		...owned(),
		kind: text("kind").notNull(),
		value: text("value").notNull(),
	},
	(t) => [
		ownedBy("person_identity_source", t),
		uniqueIndex("person_identity_key").on(t.kind, t.value, t.sourceId),
		// 人工拆分的两人允许共用联系方式，仅 HRIS 工号全局唯一。
		uniqueIndex("external_emp_identity")
			.on(t.value)
			.where(sql`${t.kind}='emp_id'`),
		index("identity_person").on(t.personId),
		index("identity_of_source").on(t.sourceId),
		sourcePolicy("identity_source", t),
	],
);
export const personEducation = pgTable(
	"person_education",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		...owned(),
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
		ownedBy("person_education_source", t),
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
		index("person_education_of_source").on(t.sourceId),
		sourcePolicy("person_education_source", t),
	],
);
const job = () => ({
	curDept: text("cur_dept").notNull().default(""),
	curTitle: text("cur_title").notNull().default(""),
	curSeqL1: text("cur_seq_l1").notNull().default(""),
	curSeqL2: text("cur_seq_l2").notNull().default(""),
	curSeqL3: text("cur_seq_l3").notNull().default(""),
	curLevel: text("cur_level").notNull().default(""),
	curLevelBand: text("cur_level_band").notNull().default(""),
	curLevelRank: integer("cur_level_rank"),
	hireDate: date("hire_date"),
});
/** 人事资料特有的任职信息；任职组织即该资料的 org_path。 */
export const employment = pgTable(
	"employment",
	{
		personId: text("person_id").primaryKey(),
		sourceId: text("source_id").notNull().unique(),
		empId: text("emp_id").notNull().unique(),
		...job(),
	},
	(t) => [
		ownedBy("employment_source", t),
		check(
			"employment_level_ranked",
			sql`(${t.curLevelBand}='')=(${t.curLevelRank} is null)`,
		),
		sourcePolicy("employment_scope", t),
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
		/** 登记那天。没填联系日期时以它为联系日。 */
		recordedDay: date("recorded_day").notNull().default(sql`current_date`),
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
		historyPolicy("person_touch_visible", t),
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
		historyPolicy("person_owner_visible", t),
	],
);
/** 面试流程归带它进来的那份招聘批次资料：随该资料可见，随该资料删除。 */
export const interviewProcess = pgTable(
	"interview_process",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		...owned(),
		externalId: text("external_id").notNull(),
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
		ownedBy("interview_process_source", t),
		unique("interview_process_source_external").on(t.sourceId, t.externalId),
		unique("interview_process_person_identity").on(t.id, t.personId),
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
		sourcePolicy("interview_process_visible", t),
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
export const resumeImport = pgTable(
	"resume_import",
	{
		id: id(),
		visibility: text("visibility", { enum: PROFILE_VISIBILITIES })
			.notNull()
			.default("public"),
		orgPath: text("org_path"),
		ownerId: accountId("owner_id").notNull(),
		fileId: text("file_id").references(() => resumeFile.id),
		filename: text("filename").notNull(),
		createdAt: created(),
		status: text("status").notNull().default("queued"),
		draft: jsonb("draft").$type<Resume>(),
		touch: jsonb("touch").$type<Touch>(),
		// 从某人的档案页上传新版时预先指定归属；读好后直接归到此人，不再按姓名猜是谁。
		targetPersonId: text("target_person_id").references(() => person.personId, {
			onDelete: "set null",
		}),
		personId: text("person_id").references(() => person.personId, {
			onDelete: "set null",
		}),
		message: text("message").notNull().default(""),
	},
	(t) => [
		index("resume_import_work")
			.on(t.createdAt, t.id)
			.where(sql`${t.status} in ('queued','processing')`),
		check("resume_import_range", ORG_RANGE(t)),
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
/** 认领或真实联系后的保护天数；约定的下次跟进日最多再保护这么多天，从登记那天算起。 */
const PROTECTION_DAYS = 14;
const FOLLOW_UP_PROTECTION_DAYS = 30;
/**
 * 每人取一份可见的生效资料作名片：看得到人事资料时用它，否则用最新的外部资料。
 * 在职与否取全公司口径，任职信息只在人事资料可见时带出。
 * 联系日取填写的联系日期，没填就是登记那天，所以没有联系日等同于没联系过；保护期只按当前跟进人自己的联系与约定计算，
 * 且都以登记那天为限：把联系日或下次跟进日填到很久以后，换不来更长的保护。
 */
const CARDS = sql`with shown as (select distinct on (src.person_id) src.id,src.person_id,src.source_kind,src.org_path,
		src.name,src.education_level,src.education_rank,src.school,src.major,src.graduation_year,src.school_tier,src.overseas_educated,src.recruitment
	from profile_source src where src.active and ${sourceVisible("src")}
	order by src.person_id,(src.source_kind='hris') desc,src.captured_at desc,src.seq desc)
	select p.person_id,h.emp_id,case when p.is_employee then '在职员工' else '外部候选人' end as talent_type,
	case when p.is_employee then '' else coalesce(touch.intent,case when touch.person_id is null then '未触达' else '已联系未明确' end) end as touch_intent,
	touch.last_touched_at,touch.next_follow_up_at,
	po.owner_id as owner_id,
	coalesce(u.name,'') as owner_name,
	case when u.id is not null and u.banned is not true and ${sql.raw(CAN_OPERATE_POOL)}
		and greatest(greatest(po.assigned_at::date, own.last_touched_at) + ${sql.raw(String(PROTECTION_DAYS))},
			case when own.next_follow_up_at is not null
				then least(own.next_follow_up_at, own.recorded_day + ${sql.raw(String(FOLLOW_UP_PROTECTION_DAYS))}) end) >= current_date
		then ${sql.raw(externalTo("u.id", "po.person_id"))}
		else false end as owner_protected,
	coalesce(j.company,'') as recent_company,coalesce(j.title,'') as recent_title,
	s.name,s.education_level,s.education_rank,s.school,s.major,s.graduation_year,s.school_tier,s.overseas_educated,s.recruitment,
	coalesce(h.cur_dept,'') as cur_dept,case when h.person_id is null then '' else s.org_path end as cur_dept_path,coalesce(h.cur_title,'') as cur_title,
	coalesce(h.cur_seq_l1,'') as cur_seq_l1,coalesce(h.cur_seq_l2,'') as cur_seq_l2,coalesce(h.cur_seq_l3,'') as cur_seq_l3,
	coalesce(h.cur_level,'') as cur_level,coalesce(h.cur_level_band,'') as cur_level_band,h.cur_level_rank,h.hire_date
	from shown s join person p on p.person_id=s.person_id
	left join employment h on h.source_id=s.id
	left join person_owner po on ${POOL_ON} and not p.is_employee and po.person_id=p.person_id
	left join auth_user u on u.id=po.owner_id
	left join (select t.person_id,(array_agg(t.intent order by ${sql.raw(TOUCH_ORDER)}) filter(where t.intent is not null))[1] as intent,
	max(${sql.raw(TOUCH_DAY)}) as last_touched_at,(array_agg(t.next_follow_up_at order by ${sql.raw(TOUCH_ORDER)}))[1] as next_follow_up_at
	from person_touch t where ${POOL_ON} group by t.person_id) touch on not p.is_employee and touch.person_id=p.person_id
	left join (select t.person_id,t.author_id,
	max(least(${sql.raw(TOUCH_DAY)}, t.recorded_day)) as last_touched_at,
	(array_agg(t.next_follow_up_at order by ${sql.raw(TOUCH_ORDER)}))[1] as next_follow_up_at,
	(array_agg(t.recorded_day order by ${sql.raw(TOUCH_ORDER)}))[1] as recorded_day
	from person_touch t where ${POOL_ON} group by t.person_id,t.author_id) own on own.person_id=po.person_id and own.author_id=po.owner_id
	left join lateral(select e.company,e.title from experience e
		where e.source_id=s.id and s.source_kind<>'hris' and not e.unemployed
		order by (e.experience_type = 'work') desc,e.end_date desc nulls first,e.start_date desc,e.id limit 1) j on true`;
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
	curDeptPath: text("cur_dept_path").notNull(),
}).as(CARDS);

export const experience = pgTable(
	"experience",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		...owned(),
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
		// 与 content-key.ts 的 experienceContentKey 逐字节一致；判定缓存以它为键，表达式不能改。
		contentKey: text("content_key")
			.notNull()
			.generatedAlwaysAs(
				sql`md5(person_id || E'\\x1f' || kind || E'\\x1f' || unemployed::text || E'\\x1f' || (start_date - date '1970-01-01')::text || E'\\x1f' || coalesce((end_date - date '1970-01-01')::text, '') || E'\\x1f' || company || E'\\x1f' || department || E'\\x1f' || department_path || E'\\x1f' || coalesce(company_meta::text, '') || E'\\x1f' || title || E'\\x1f' || seq_l1 || E'\\x1f' || seq_l2 || E'\\x1f' || seq_l3 || E'\\x1f' || level || E'\\x1f' || description || case when experience_type = 'work' then '' else E'\\x1f' || experience_type end)`,
			),
		// 抽取与对齐的输入只有这三项；结论表按它取结论，同样的文字不论归谁、重传几次都只问一次模型。
		deriveInputKey: text("derive_input_key")
			.notNull()
			.generatedAlwaysAs(
				sql`md5(title || E'\\x1f' || company || E'\\x1f' || description)`,
			),
		/** 已落到说法与推断序列上的结论版本；结论本身只在 conclusion 表里。 */
		extractApplied: text("extract_applied"),
		alignApplied: text("align_applied"),
	},
	(t) => [
		ownedBy("experience_source", t),
		// 同一份资料内不重复；两份资料写了同一段经历时各存一行，互不牵连。
		unique("experience_source_content").on(t.sourceId, t.contentKey),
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
		check("experience_months_positive", sql`${t.months} > 0`),
		check(
			"experience_dates_ordered",
			sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`,
		),
		index("experience_person").on(t.personId, t.startDate),
		// 检索目录按（人、内容键）找同一段经历的另一份，只算最早可见的那份。
		index("experience_person_content").on(t.personId, t.contentKey),
		index("experience_derive_input").on(t.deriveInputKey),
		sourcePolicy("experience_in_scope", t),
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
			sql`${t.personId} in (select person_id from visible_source where source_kind='hris')`,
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
 * 同一个人的两份资料写了同一段经历（内容键相同）时只留可见的最早一份：月数、段数、依据与核验都不重复计。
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
	where not e.unemployed and ${ownedByVisibleSource("e.source_id")}
		and not exists (
			select 1 from experience twin
			where twin.person_id = e.person_id and twin.content_key = e.content_key and twin.id < e.id
				and ${ownedByVisibleSource("twin.source_id")})`);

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
	where r.person_id in (${VISIBLE_EMPLOYEES})`);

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
	where r.person_id in (${VISIBLE_EMPLOYEES})`);

export const catalogTouch = catalog
	.view("touch", {
		person_id: text("person_id"),
		touched_at: date("touched_at"),
		intent: text("intent"),
		next_follow_up_at: date("next_follow_up_at"),
		notes: text("notes"),
	})
	.as(sql`select t.person_id, ${sql.raw(TOUCH_DAY)} as touched_at, t.intent, t.next_follow_up_at, nullif(btrim(t.notes), '') as notes
 from person_touch t where t.person_id in (${VISIBLE_EXTERNAL_PEOPLE})
	and not exists(select from person hired where hired.person_id=t.person_id and hired.is_employee)`);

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
	// 逐段教育优先；资料只写了最高学历汇总、没有逐段时用汇总补一行。不用 CTE，按人查询时条件才能下推。
	.as(sql`select person_id, nullif(education_level,'') as education, max(education_rank) as education_rank,
		nullif(school,'') as school, nullif(major,'') as major, max(nullif(school_tier,'')) as school_tier,
		case bool_or(overseas_educated) when true then '是' when false then '否' end as overseas,
		graduation_year, start_date, end_date
	from (
		select pe.person_id, pe.education_level, pe.education_rank, pe.school, pe.major,
			pe.school_tier, pe.overseas_educated, pe.graduation_year, pe.start_date, pe.end_date
		from person_education pe join profile_source src on src.id=pe.source_id
		where ${sourceVisible("src")}
		union all
		select src.person_id, src.education_level, src.education_rank, src.school, src.major,
			src.school_tier, src.overseas_educated, src.graduation_year, null::date, null::date
		from profile_source src
		where src.active and ${sourceVisible("src")}
			and coalesce(nullif(src.school,''), nullif(src.major,''), nullif(src.education_level,'')) is not null
			and not exists (select from person_education d where d.source_id=src.id)
	) facts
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
	where ${ownedByVisibleSource("ip.source_id")}`);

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
	where ${ownedByVisibleSource("ip.source_id")}`);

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
	visibleSource,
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

export const CONCLUSION_KINDS = [
	"assess",
	"extract",
	"align",
	"review",
	"resume_parse",
] as const;

/**
 * 模型结论的唯一存放处：同一个函数版本对同一份输入只有一条结论，业务行只记自己用到了哪一版。
 * 简历解析的结论含个人信息，只读角色读不到。
 */
export const conclusion = pgTable(
	"conclusion",
	{
		kind: text("kind", { enum: CONCLUSION_KINDS }).notNull(),
		fnVersion: text("fn_version").notNull(),
		inputKey: text("input_key").notNull(),
		output: jsonb("output"),
		failed: boolean("failed").notNull().default(false),
		model: text("model"),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		primaryKey({ columns: [t.kind, t.fnVersion, t.inputKey] }),
		// 核验结论的键以判据开头：按判据取全部结论走这条前缀索引。
		index("conclusion_assess_prefix")
			.on(t.fnVersion, t.inputKey.op("text_pattern_ops"))
			.where(sql`${t.kind} = 'assess'`),
		check(
			"conclusion_kind_valid",
			sql`${t.kind} in (${enumValues(CONCLUSION_KINDS)})`,
		),
		check(
			"conclusion_output_or_failed",
			sql`(${t.output} is null) = ${t.failed}`,
		),
		// 核验结论的取值范围由数据库把关：分数 1 到 100 的整数，不符合的不带分数和摘录。
		check(
			"conclusion_assess_valid",
			sql`${t.kind} <> 'assess' or ${t.failed} or (
				(${t.output} ->> 'verdict') in ('fit','borderline','unfit')
				and ((${t.output} ->> 'score') is null or ((${t.output} ->> 'verdict') in ('fit','borderline') and (${t.output} ->> 'score') ~ '^(100|[1-9][0-9]?)$'))
				and ((${t.output} ->> 'quote') is null or ((${t.output} ->> 'verdict') in ('fit','borderline') and char_length(${t.output} ->> 'quote') <= 160))
				and ((${t.output} ->> 'reason') is null or char_length(${t.output} ->> 'reason') <= 120))`,
		),
		pgPolicy("conclusion_without_resumes", {
			for: "select",
			to: "public",
			using: sql`${t.kind} <> 'resume_parse'`,
		}),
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

/**
 * person_ids 不建外键，确保人员删除后审计仍可按编号追溯。
 * 单份资源的查看带 resource_* 与 access_day，同一账号同一天对同一份资源只留一条。
 */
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
		channel: text("channel", { enum: AUDIT_CHANNELS }),
		tokenId: text("token_id").references(() => apiToken.id, {
			onDelete: "set null",
		}),
		resourceType: text("resource_type", { enum: AUDIT_RESOURCES }),
		resourceId: text("resource_id"),
		accessDay: date("access_day"),
	},
	(t) => [
		index("audit_event_operations_1")
			.on(t.id)
			.where(sql`${t.userId} is not null or ${t.channel} = 'system'`),
		index("audit_event_people").using("gin", t.personIds),
		index("audit_event_action").on(t.action, t.id.desc().nullsFirst()),
		uniqueIndex("audit_event_view_idempotent")
			.on(t.userId, t.action, t.resourceType, t.resourceId, t.accessDay)
			.where(
				sql`${t.userId} is not null and ${t.resourceId} is not null and ${t.accessDay} is not null`,
			),
		check(
			"audit_event_actor_subject_v4",
			sql`
		(${t.channel} is null) = (${t.action} = 'derive-read') and
		(${t.channel} is null or ${t.channel} in (${enumValues(AUDIT_CHANNELS)})) and
		case
			when ${t.channel} is null then ${t.userId} is null
			when ${t.channel} <> 'system' then ${t.userId} is not null
			when ${t.userId} is null then ${t.action} in (${enumValues(ACCOUNT_ACTIONS)})
			else ${t.action} in (${enumValues(SYSTEM_IMPORT_ACTIONS)}) end and
		(${t.resourceType} is null) = (${t.resourceId} is null) and
		(${t.resourceType} is null) = (${t.accessDay} is null) and
		(${t.personIds} is null or (cardinality(${t.personIds}) > 0 and array_position(${t.personIds}, null) is null)) and
		case
			when ${t.resourceType} is not null then
				${t.action} in (${enumValues(RESOURCE_VIEW_ACTIONS)}) and
				${t.resourceType} in (${enumValues(AUDIT_RESOURCES)}) and
				${t.text} is null and ${t.accountId} is null and
				(${t.personIds} is not null or ${t.resourceType} = 'pending-resume')
			when ${t.action} in (${enumValues(PEOPLE_ACTIONS)}) then
				${t.personIds} is not null and ${t.text} is null and ${t.accountId} is null
			when ${t.action} = 'search' then ${t.text} is not null and ${t.personIds} is null and ${t.accountId} is null
			when ${t.action} in (${enumValues(ACCOUNT_ACTIONS)}) then
				${t.accountId} is not null and ${t.personIds} is null
			when ${t.action} in (${enumValues(TASK_ACTIONS)})
				then num_nonnulls(${t.text}, ${t.personIds}, ${t.accountId}) = 0
			when ${t.action} = 'workspace-op' then
				${t.text} is not null and ${t.accountId} is null
			else false end`,
		),
	],
);

/**
 * 一次运行：搜索理解、助手回复、简历导入与后台任务共用同一套状态、租约与取消。
 * 持有它的进程定时续租；租约过期即视为中断，读的时候据此判断，下一次写入时才改记。
 */
export const run = pgTable(
	"run",
	{
		id: id(),
		kind: text("kind", { enum: RUN_KINDS }).notNull(),
		subjectId: text("subject_id").notNull(),
		ownerId: text("owner_id").references(() => authUser.id, {
			onDelete: "cascade",
		}),
		status: text("status", { enum: RUN_STATUSES }).notNull().default("running"),
		leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(),
		cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
		error: text("error"),
		result: jsonb("result"),
		createdAt: created(),
		finishedAt: timestamp("finished_at", { withTimezone: true }),
	},
	(t) => [
		// 同一对象同时只有一次运行在跑：多个实例并发发起时由它裁决。
		uniqueIndex("run_one_active")
			.on(t.kind, t.subjectId)
			.where(sql`${t.status} = 'running'`),
		index("run_subject_recent").on(
			t.kind,
			t.subjectId,
			t.createdAt.desc().nullsFirst(),
		),
		index("run_owner_active").on(t.ownerId, t.kind, t.status),
		check(
			"run_state",
			sql`${t.kind} in (${enumValues(RUN_KINDS)})
				and ${t.status} in (${enumValues(RUN_STATUSES)})
				and (${t.kind} in (${enumValues(OWNED_RUN_KINDS)})) = (${t.ownerId} is not null)
				and (${t.status} = 'running') = (${t.finishedAt} is null)
				and (${t.status} = 'failed') = (${t.error} is not null)`,
		),
		readPolicy(
			"run_visible",
			sql`case ${t.kind} when 'copilot' then ${COPILOT_ON} and ${t.ownerId} = ${SCOPE}
				when 'resume_import' then ${POOL_ON} and ${t.ownerId} = ${SCOPE}
				else ${ALL} or case when ${t.ownerId} is null
					then exists(select from auth_user u where u.id=${SCOPE} and u.banned is not true and ${sql.raw(isAdminSql("u"))})
					else ${t.ownerId} = ${SCOPE} end end`,
		),
	],
);

/** 运行期间只追加的事件：进度、日志与唯一一条结束事件。 */
export const runEvent = pgTable(
	"run_event",
	{
		id: bigint("id", { mode: "number" })
			.primaryKey()
			.generatedAlwaysAsIdentity(),
		runId: text("run_id")
			.notNull()
			.references(() => run.id, { onDelete: "cascade" }),
		seq: integer("seq").notNull(),
		type: text("type").notNull(),
		payload: jsonb("payload").notNull(),
		createdAt: created(),
	},
	(t) => [
		unique("run_event_order").on(t.runId, t.seq),
		readPolicy("run_event_visible", sql`${t.runId} in (select id from run)`),
	],
);

/** 后台任务的来历与产出；状态、心跳与日志都在它的 run 上。 */
export const taskRun = pgTable(
	"task_run",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		kind: text("kind", { enum: TASK_KINDS }).notNull(),
		runId: text("run_id")
			.notNull()
			.unique()
			.references(() => run.id, { onDelete: "cascade" }),
		trigger: text("trigger", { enum: TASK_TRIGGERS }),
		processed: integer("processed"),
		requestEventId: integer("request_event_id")
			.unique()
			.references(() => auditEvent.id),
		source: text("source").notNull().default(""),
		startedAt: timestamp("started_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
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
		/** 仅判定方凭空起出的上位名置 true，与语料里原样登记的词区分。 */
		coined: boolean("coined").notNull().default(false),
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

/** 待判词队列：收词时定下这个词的人数与参考词，判定写在 conclusion 表里，生效后这一行删掉。 */
export const reviewWord = pgTable("review_word", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	fnVersion: text("fn_version").notNull(),
	word: text("word").notNull().unique(),
	people: integer("people").notNull(),
	/** 亲手写这个词的人数；为 0 的是判定方起的上位名字，再判时不能另起新名字。 */
	writers: integer("writers").notNull(),
	near: jsonb("near").$type<{ word: string; people: number }[]>().notNull(),
	inputKey: text("input_key")
		.notNull()
		.generatedAlwaysAs(
			sql`md5(word || E'\\x1f' || people::text || E'\\x1f' || near::text)`,
		),
	collectedAt: timestamp("collected_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

export const SHORT_ROUTES = [
	"skill",
	"title",
] as const satisfies readonly Route[];

/** 说法词典：登记的短文字与技能，没有行级安全，简历原文不进来。用 md5(text) 保证唯一，不受 btree 索引的长度上限约束。 */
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
		route: text("route", { enum: DICTIONARY_ROUTES }).notNull(),
		phraseId: integer("phrase_id")
			.notNull()
			.references(() => phrase.id, { onDelete: "cascade" }),
		engagement: text("engagement", { enum: ENGAGEMENTS }),
	},
	(t) => [
		primaryKey({ columns: [t.experienceId, t.route, t.phraseId] }),
		index("experience_phrase_phrase").on(t.phraseId),
		check(
			"experience_phrase_route_valid_9",
			sql`${t.route} in ('role', 'title', 'skill', 'department', 'company')`,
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
		privateTerms: jsonb("private_terms").$type<string[]>(),
		spec: jsonb("spec").$type<SearchSpec>(),
		notes: jsonb("notes").$type<TurnNotes>(),
		trace: jsonb("trace").$type<TraceStep[]>(),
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
		// 理解过程只在这句话理解完成时随条件一起写下；没理解完的进度与原因在它的 run 上。
		check(
			"search_turn_settled_trace",
			sql`${t.trace} is null or (${t.rawText} is not null and ${t.spec} is not null)`,
		),
		// 每条条件都带判断树；旧格式的记录由 db:upgrade-specs 换完后这条约束才算核对过。
		check(
			"search_turn_spec_canonical",
			sql`${t.spec} is null or (
				jsonb_typeof(${t.spec}->'conditions') is not distinct from 'array'
				and not jsonb_path_exists(${t.spec}, '$.conditions[*] ? (!(@.predicate.type() == "object"))')
			)`,
		),
		index("search_turn_root").on(t.rootTurnId),
		index("search_turn_recent").on(t.ownerId, t.createdAt),
		readPolicy("search_turn_private", sql`${ALL} or ${t.ownerId} = ${SCOPE}`),
	],
);

export type SearchTurn = typeof searchTurn.$inferSelect;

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
		/** 关联搜索的条件摘要：协作者读不到创建人的搜索记录，清单自带这一句。 */
		searchSummary: text("search_summary").notNull().default(""),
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
			sql`${SOURCING_ON} and (${ALL} or (${VIEWER_ACTIVE} and (${t.ownerId} = ${SCOPE} or (${t.visibility} = 'org' and ${sql.raw(orgVisibleToViewer(SCOPE_SETTING, "sourcing_list.org_path"))}))))`,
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
			sql`${t.listId} in (select id from sourcing_list) and ${t.personId} in (select person_id from visible_source)`,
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
		status: text("status", { enum: ["done", "stopped", "failed"] })
			.notNull()
			.default("done"),
		activities: jsonb("activities").$type<CopilotActivity[]>(),
		refs: jsonb("refs").$type<CopilotRef[]>(),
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
		check(
			"copilot_message_status_2",
			sql`${t.status} in ('done','stopped','failed')`,
		),
		check("copilot_message_role", sql`${t.role} in ('user','assistant')`),
	],
);

/** 带幂等键的一批写操作提交后留下回执：同一个键重复提交直接返回这份回执，不再执行。 */
export const operationCommit = pgTable(
	"operation_commit",
	{
		idempotencyKey: text("idempotency_key").primaryKey(),
		actorId: text("actor_id")
			.notNull()
			.references(() => authUser.id, { onDelete: "cascade" }),
		/** 这批操作的指纹：同一个键只能重放同一批操作。升级前的回执没有记，为空串。 */
		opsHash: text("ops_hash").notNull(),
		receipts: jsonb("receipts").$type<CommitReceipt[]>().notNull(),
		createdAt: created(),
	},
	(t) => [readPolicy("operation_commit_private", sql`${t.actorId} = ${SCOPE}`)],
);

export const SCOPED_TABLES = [
	run,
	runEvent,
	operationCommit,
	searchTurn,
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
	experience,
	employeeRecord,
	experiencePhrase,
	conclusion,
] as const;
