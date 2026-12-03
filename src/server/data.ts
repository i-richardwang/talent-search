/**
 * 人员总库的那张表，和一个人的详情：名片、每一段经历连同读出的技能、教育、面试、简历版本与
 * 联系流水。只读。
 */

import "@tanstack/react-start/server-only";
import { asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { catalogSchema } from "#/db/catalog-schema";
import { PERSON_ROLE, roleMatches } from "#/db/person-role";
import {
	company,
	companyAlias,
	experience,
	type PersonCard,
	personCard,
} from "#/db/schema";
import { type DbExecutor, type Scope, withReadSnapshot } from "#/db/snapshot";
import { pageAt, tablePage } from "#/lib/paging";
import type { PersonRole } from "#/lib/person-status";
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

/** 数据页那张表的一行。 */
export type PersonRow = PersonRole &
	Pick<
		PersonCard,
		"personId" | "name" | "empId" | "touchIntent" | "nextFollowUpAt"
	>;

/**
 * 在当前账号可见的人里按姓名、工号或名字下面那一行写出的任职（`roleMatches`）找，一页
 * `PAGE_SIZE` 个（`lib/paging.ts`）；不给词就按人员编号从头列。
 */
export function peoplePage(scope: Scope, needle: string, page: unknown) {
	return withReadSnapshot(scope, async (client) => {
		const pattern = `%${escapeLike(needle.trim())}%`;
		const match = `(p.name ilike $1 or p.emp_id ilike $1 or ${roleMatches("$1")})`;
		const total =
			(
				await client.query<{ n: number }>(
					`select count(*)::int as n from person_card p where ${match}`,
					[pattern],
				)
			).rows[0]?.n ?? 0;
		const at = pageAt(total, page);
		const { rows } = await client.query<PersonRow>(
			`select p.person_id as "personId", p.name, p.emp_id as "empId", ${PERSON_ROLE},
				p.touch_intent as "touchIntent", p.next_follow_up_at::text as "nextFollowUpAt"
			 from person_card p
			 where ${match}
			 order by p.person_id
			 limit ${at.limit} offset ${at.offset}`,
			[pattern],
		);
		return tablePage(rows, total, at);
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

/**
 * 教育经历读数据目录的教育视图，和按学历、学校找人读的是同一份：可见来源的逐段记录，只有学历
 * 摘要的来源用摘要补一段，不同来源里的同一段合成一行。
 */
async function educationsFor(
	store: DbExecutor,
	personId: string,
): Promise<EducationEntry[]> {
	const { rows } = await store.execute<EducationEntry>(sql`
		select coalesce(school,'') as school, coalesce(major,'') as major,
		coalesce(education,'') as "educationLevel", coalesce(school_tier,'') as "schoolTier",
		case overseas when '是' then true when '否' then false end as "overseasEducated",
		start_date::text as "startDate", end_date::text as "endDate", graduation_year as "graduationYear"
		from ${sql.identifier(catalogSchema())}.education
		where person_id=${personId}
		order by graduation_year desc nulls last, end_date desc nulls last, education_rank desc nulls last,
		start_date desc nulls last, school, major, education`);
	return rows;
}

/**
 * 一个人的详情：抽屉、搜索右栏和完整档案读的是同一份。只读取展示所需的字段，存储身份与
 * 解析状态留在服务端。给了 `listId` 时只认这份清单里的人。`scope` 看不到的人和没有这个人
 * 一样是 null。
 */
export function personDetail(scope: Scope, reference: string, listId?: string) {
	return withReadSnapshot(scope, async (client) => {
		const store = drizzle(client);
		const profile = await profileFor(client, reference, listId);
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
				skills: sql<PersonDetail["timeline"][number]["skills"]>`coalesce((
					select json_agg(json_build_object('text', p.text, 'engagement', ep.engagement) order by p.text)
					from experience_phrase ep join phrase p on p.id = ep.phrase_id
					where ep.experience_id = ${experience.id} and ep.route = 'skill'), '[]'::json)`,
			})
			.from(experience)
			.leftJoin(companyAlias, eq(companyAlias.rawName, experience.company))
			.leftJoin(company, eq(company.name, companyAlias.company))
			.where(eq(experience.personId, profile.person.personId))
			.orderBy(asc(experience.startDate), asc(experience.id));
		return { ...profile, timeline } satisfies PersonDetail;
	});
}
