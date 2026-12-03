/**
 * 数据页看的东西：库里此刻有谁、每个人的每一段、以及解析给这一段算出了什么。
 *
 * 检索给招聘的人看命中；这两页给管数据的人看**库里到底是什么**——同步进来的
 * 原始一半和解析写上的那一半并排放着，一段有没有解析到当前版本、抽出了哪些能力词
 * 和各自的投入档、对到了哪个序列，都在这里核对。只读。
 */

import "@tanstack/react-start/server-only";
import { asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { deriveStandard } from "#/corpus/derive-standard";
import { catalogSchema } from "#/db/catalog-schema";
import {
	company,
	companyAlias,
	type Experience,
	experience,
	groupedEducation,
	type PersonCard,
	personCard,
} from "#/db/schema";
import { type DbExecutor, type Scope, withReadSnapshot } from "#/db/snapshot";
import type { Engagement } from "#/lib/engagement";
import { pageAt, type TablePage, tablePage } from "#/lib/paging";
import { escapeLike } from "#/lib/sql";
import type {
	EducationEntry,
	InterviewEntry,
	InterviewRoundEntry,
	PersonDetail,
	ResultPerson,
} from "#/search/result";
import { ownerFor } from "#/server/person-owners";
import { touchesFor } from "#/server/person-touches";
import { sourcesFor } from "./resume-files";

/** 业务覆盖面向所有登录账号；经历段的解析进度只在 `parsing` 为真（管理员）时读。 */
async function dataCoverage(c: PoolClient, version: string, parsing: boolean) {
	const {
		rows: [people],
	} = await c.query<{
		totalPeople: number;
		employees: number;
		externalPeople: number;
		withInterviews: number;
		withEvaluations: number;
	}>(`select
		count(*)::int as "totalPeople",
		count(*) filter (where p.talent_type = '在职员工')::int as employees,
		count(*) filter (where p.talent_type = '外部候选人')::int as "externalPeople",
		count(i.person_id)::int as "withInterviews",
		count(*) filter(where i.evaluated)::int as "withEvaluations"
		from person_card p left join (
			select person_id,bool_or(has_evaluation='是') as evaluated
			from "${catalogSchema()}".interview group by person_id
		) i using(person_id)`);
	const { rows: channels } = await c.query<{
		channel: string;
		n: number;
	}>(`select coalesce(nullif(btrim(p.recruitment), ''), '未标注') as channel, count(*)::int as n
		from person_card p
		where p.talent_type = '外部候选人'
		group by 1
		order by n desc, channel asc`);
	if (!people) throw new Error("未能读取数据覆盖统计");
	return {
		...people,
		byRecruitment: Object.fromEntries(channels.map((r) => [r.channel, r.n])),
		missingEvaluations: people.withInterviews - people.withEvaluations,
		parsing: parsing ? await parsingProgress(c, version) : null,
	};
}

/** 非待业经历段按当前解析标准的进度。 */
async function parsingProgress(c: PoolClient, version: string) {
	const {
		rows: [segments],
	} = await c.query<{ total: number; parsed: number }>(
		`select count(*)::int as total,
   count(*) filter(where derived_identity=$1)::int as parsed from experience where not unemployed`,
		[version],
	);
	if (!segments) throw new Error("未能读取解析进度");
	return { ...segments, pending: segments.total - segments.parsed };
}

/** 数据页那张表的一行。 */
export type PersonRow = Pick<
	PersonCard,
	| "personId"
	| "name"
	| "curDept"
	| "curTitle"
	| "curLevel"
	| "touchIntent"
	| "lastTouchedAt"
	| "nextFollowUpAt"
	| "recentCompany"
	| "recentTitle"
	| "empId"
	| "talentType"
> & {
	/** 这个人有几段 */
	segments: number;
	/** 其中几段还没解析到当前版本 */
	pending: number;
};

/**
 * 在当前账号可见的人里按名字、工号或最近公司找，一页 `PAGE_SIZE` 个（`lib/paging.ts`）；不给词就按
 * 人员编号从头列。
 */
async function readPeople(
	client: PoolClient,
	version: string,
	visibleTotal: number,
	needle: string,
	page: unknown,
): Promise<TablePage<PersonRow>> {
	const pattern = `%${escapeLike(needle.trim())}%`;
	const match =
		"(e.name ilike $1 or e.emp_id ilike $1 or e.recent_company ilike $1)";
	const total = needle.trim()
		? ((
				await client.query<{ n: number }>(
					`select count(*)::int as n from person_card e where ${match}`,
					[pattern],
				)
			).rows[0]?.n ?? 0)
		: visibleTotal;
	const at = pageAt(total, page);
	const { rows } = await client.query<PersonRow>(
		`select e.person_id as "personId", e.name,e.emp_id as "empId",e.talent_type as "talentType",e.cur_dept as "curDept",e.cur_level as "curLevel",
			e.touch_intent as "touchIntent",e.last_touched_at::text as "lastTouchedAt",e.next_follow_up_at::text as "nextFollowUpAt",e.cur_title as "curTitle",e.recent_company as "recentCompany",e.recent_title as "recentTitle",
			count(x.id)::int as segments,
			count(x.id) filter (where not x.unemployed and x.derived_identity is distinct from $2)::int as pending
		 from person_card e
		 left join experience x on x.person_id = e.person_id
		 where ${match}
		 group by e.touch_intent,e.last_touched_at,e.next_follow_up_at,e.person_id,e.emp_id,e.name,e.cur_dept,e.cur_level,e.cur_title,e.talent_type,e.recent_company,e.recent_title
		 order by e.person_id
		 limit ${at.limit} offset ${at.offset}`,
		[pattern, version],
	);
	return tablePage(rows, total, at);
}

export function peoplePage(
	scope: Scope,
	needle: string,
	page: unknown,
	parsing = false,
) {
	return withReadSnapshot(scope, async (client) => {
		const { version } = await deriveStandard(client);
		const overview = await dataCoverage(client, version, parsing);
		const list = await readPeople(
			client,
			version,
			overview.totalPeople,
			needle,
			page,
		);
		return { list, overview };
	});
}

/** 导出快照中的每个人及其资料范围须与当前账号可见的名片一致。 */
export function canExport(
	scope: Scope,
	selected: readonly Pick<ResultPerson, "personId" | "accessKey">[],
) {
	return withReadSnapshot(scope, async (client) => {
		const {
			rows: [result],
		} = await client.query<{ n: number }>(
			`select count(distinct p.person_id)::int as n
			from jsonb_to_recordset($1) selection("personId" text, "accessKey" text)
			join person_card p on p.person_id=selection."personId" and p.access_key=selection."accessKey"`,
			[JSON.stringify(selected)],
		);
		return selected.length > 0 && result?.n === selected.length;
	});
}

/** 一段连它的解析结果。 */
export type SegmentView = Pick<
	Experience,
	| "id"
	| "kind"
	| "experienceType"
	| "startDate"
	| "endDate"
	| "months"
	| "company"
	| "department"
	| "departmentPath"
	| "title"
	| "level"
	| "description"
	| "seqL1"
	| "seqL2"
	| "seqL3"
	| "seqInferredL1"
	| "seqInferredL2"
	| "unanswered"
> & {
	/** 解析到当前版本了没有 */
	derived: boolean;
	skills: { text: string; engagement: Engagement | null }[];
};

export type PersonProfile = PersonDetail["person"];

/** 详情在同一快照内读取名片、简历版本和联系流水。优先按人员编号定位，其次按可见的工号定位。 */
async function profileFor(
	client: PoolClient,
	reference: string,
	listId?: string,
) {
	const store = drizzle(client);
	const identity =
		listId === undefined
			? sql`${personCard.personId} in (${reference}, (select person_id from employment where emp_id=${reference}))`
			: sql`${personCard.personId} = ${reference} and exists (select 1 from sourcing_list_member m where m.list_id=${listId} and m.person_id=${personCard.personId})`;

	const [row] = await store
		.select({
			personId: personCard.personId,
			empId: personCard.empId,
			talentType: personCard.talentType,
			touchIntent: personCard.touchIntent,
			lastTouchedAt: personCard.lastTouchedAt,
			nextFollowUpAt: personCard.nextFollowUpAt,
			ownerProtected: personCard.ownerProtected,
			ownerId: personCard.ownerId,
			ownerName: personCard.ownerName,
			pools: personCard.pools,
			recentCompany: personCard.recentCompany,
			recentTitle: personCard.recentTitle,
			name: personCard.name,
			curDept: personCard.curDept,
			curTitle: personCard.curTitle,
			curSeqL1: personCard.curSeqL1,
			curSeqL2: personCard.curSeqL2,
			curSeqL3: personCard.curSeqL3,
			curLevel: personCard.curLevel,
			hireDate: personCard.hireDate,
			educationLevel: personCard.educationLevel,
			school: personCard.school,
			major: personCard.major,
			graduationYear: personCard.graduationYear,
			schoolTier: personCard.schoolTier,
			overseasEducated: personCard.overseasEducated,
			recruitment: personCard.recruitment,
		})
		.from(personCard)
		.where(identity)
		.orderBy(desc(eq(personCard.personId, reference)))
		.limit(1);
	if (!row) return null;
	const owner = await ownerFor(client, row);
	const { ownerId, ownerName, ownerProtected, ...person } = row;
	const sources = await sourcesFor(store, person.personId);
	const touches = await touchesFor(store, person.personId);
	const educations = await educationsFor(store, person.personId);
	const interviews = await interviewsFor(store, person.personId);
	return { person, owner, educations, interviews, sources, touches };
}

async function interviewsFor(
	store: DbExecutor,
	personId: string,
): Promise<InterviewEntry[]> {
	const { rows: processes } = await store.execute<
		Omit<InterviewEntry, "rounds">
	>(sql`
		select id, recruitment, job_title as "jobTitle",
			job_seq_l1 as "jobSeqL1", job_seq_l2 as "jobSeqL2",
			target_level as "targetLevel",
			applied_at::text as "appliedAt", ended_at::text as "endedAt",
			outcome, outcome_reason as "outcomeReason",
			overall_score as "overallScore",
			evaluation_missing as "evaluationMissing"
		from interview_process
		where person_id = ${personId}
		order by coalesce(ended_at, applied_at) desc nulls last,
			applied_at desc nulls last, id desc`);
	if (processes.length === 0) return [];
	const { rows: rounds } = await store.execute<
		InterviewRoundEntry & { processId: number }
	>(sql`
		select id, process_id as "processId", round_no as "roundNo",
			round_name as "roundName", interviewed_at::text as "interviewedAt",
			result, round_score as "roundScore",
			dimension_scores as "dimensionScores",
			comment, strengths, weaknesses, risks
		from interview_round
		where person_id = ${personId}
		order by process_id, round_no asc, id asc`);
	const byProcess = Map.groupBy(rounds, (round) => round.processId);
	return processes.map((process) => ({
		...process,
		rounds: (byProcess.get(process.id) ?? []).map(
			({ processId: _, ...round }) => round,
		),
	}));
}

async function educationsFor(
	store: DbExecutor,
	personId: string,
): Promise<EducationEntry[]> {
	const { rows } = await store.execute<EducationEntry>(sql`
		select id, school, major, education_level as "educationLevel",
		coalesce(school_tier,'') as "schoolTier", overseas_educated as "overseasEducated",
		start_date::text as "startDate", end_date::text as "endDate", graduation_year as "graduationYear"
		from (${groupedEducation(sql`select * from person_education where person_id=${personId}`)}) ed
		order by graduation_year desc nulls last, end_date desc nulls last, education_rank desc nulls last, id`);
	return rows;
}

/** `scope` 看得到的一个人的档案和每一段；看不到和没有这个人一样是 null。 */
export async function personData(
	scope: Scope,
	reference: string,
	listId?: string,
) {
	return withReadSnapshot(scope, async (client) => {
		const profile = await profileFor(client, reference, listId);
		if (!profile) return null;
		const { version } = await deriveStandard(client);

		const { rows } = await client.query<
			Omit<SegmentView, "skills"> & { skills: SegmentView["skills"] | null }
		>(
			`select x.id, x.kind, x.experience_type as "experienceType", x.start_date::text as "startDate", x.end_date::text as "endDate",
			x.months, x.company, x.department, x.department_path as "departmentPath", x.title, x.level, x.description,
			x.seq_l1 as "seqL1", x.seq_l2 as "seqL2", x.seq_l3 as "seqL3",
			x.seq_inferred_l1 as "seqInferredL1", x.seq_inferred_l2 as "seqInferredL2",
			x.derived_identity is not distinct from $2 as derived, x.unanswered,
			(select json_agg(json_build_object('text', p.text, 'engagement', ep.engagement) order by p.text)
			 from experience_phrase ep join phrase p on p.id = ep.phrase_id
			 where ep.experience_id = x.id and ep.route = 'skill') as skills
		 from experience x
		 where x.person_id = $1
		 order by x.start_date, x.id`,
			[profile.person.personId, version],
		);
		return {
			...profile,
			segments: rows.map((row) => ({
				...row,
				skills: row.skills ?? [],
			})),
		};
	});
}

/**
 * 单人详情只读取展示所需的字段，存储身份与解析状态留在服务端。`scope` 看不到的人和没有
 * 这个人一样是 null。
 */
export function personDetail(scope: Scope, reference: string) {
	return withReadSnapshot(scope, async (client) => {
		const store = drizzle(client);
		const profile = await profileFor(client, reference);
		if (!profile) return null;
		const timeline = await store
			.select({
				id: experience.id,
				kind: experience.kind,
				experienceType: experience.experienceType,
				startDate: experience.startDate,
				endDate: experience.endDate,
				company: experience.company,
				department: experience.department,
				departmentPath: experience.departmentPath,
				companyMeta: experience.companyMeta,
				title: experience.title,
				level: experience.level,
				description: experience.description,
				seqL1: experience.seqL1,
				seqL2: experience.seqL2,
				seqL3: experience.seqL3,
				seqInferredL1: experience.seqInferredL1,
				seqInferredL2: experience.seqInferredL2,
				months: experience.months,
				// 库里的主营连同上级；详情只写最细的一级，上级从它看得出来
				mainIndustries: sql<string[]>`array(
					select m from unnest(${company.mainIndustries}) as m
					where not exists (
						select 1 from industry i
						where i.parent = m and i.name = any(${company.mainIndustries}))
					order by m)`,
			})
			.from(experience)
			.leftJoin(companyAlias, eq(companyAlias.rawName, experience.company))
			.leftJoin(company, eq(company.name, companyAlias.company))
			.where(eq(experience.personId, profile.person.personId))
			.orderBy(asc(experience.startDate), asc(experience.id));
		return { ...profile, timeline } satisfies PersonDetail;
	});
}
