import "@tanstack/react-start/server-only";
import { asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import { ownerFor } from "#/capabilities/pool/person-owners";
import { touchesFor } from "#/capabilities/pool/person-touches";
import { sourcesFor } from "#/capabilities/pool/resume-files";
import { pageAt, tablePage } from "#/kernel/paging";
import type { PersonRow } from "#/kernel/person";
import type {
	EducationEntry,
	InterviewEntry,
	InterviewRoundEntry,
	PersonDetail,
	PersonOwnerSummary,
} from "#/kernel/search/result";
import { escapeLike } from "#/kernel/sql";
import { catalogSchema } from "#/platform/db/catalog-schema";
import { PERSON_ROLE, roleMatches } from "#/platform/db/person-role";
import {
	company,
	companyOf,
	experience,
	personCard,
} from "#/platform/db/schema";
import {
	type DbExecutor,
	type Scope,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { moduleEnabled } from "#/platform/runtime/deployment";

const NO_OWNER: PersonOwnerSummary = {
	id: null,
	name: "",
	activeProtection: false,
	canClaim: false,
	canTransfer: false,
	canRelease: false,
};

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
				p.cur_seq_l1 as "curSeqL1", p.cur_seq_l2 as "curSeqL2",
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

async function profileFor(
	client: PoolClient,
	reference: string,
	listId: string | undefined,
	pool: boolean,
	includeAuthorId: boolean,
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
	const { ownerId, ownerName, ownerProtected, ...person } = row;
	const educations = await educationsFor(store, person.personId);
	if (!pool)
		return {
			person,
			owner: NO_OWNER,
			educations,
			interviews: [],
			sources: [],
			touches: [],
		};
	const owner = await ownerFor(client, row);
	const sources = await sourcesFor(store, person.personId);
	const touches = await touchesFor(store, person.personId, includeAuthorId);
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

/** 复用 catalog.education 视图，保持与检索口径一致。 */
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

type DetailOptions = {
	includeAuthorId?: boolean;
	listId?: string;
	/** 查看者看不了外部人才库时不读跟进人、原件、联系与面试记录。 */
	pool?: boolean;
};

export function personDetail(
	scope: Scope,
	reference: string,
	options: DetailOptions = {},
) {
	return withReadSnapshot(scope, (client) =>
		personDetailIn(client, reference, options),
	);
}

/** 须在已声明范围的读取快照里调用，便于和同一快照里的其他读取共用一次往返。 */
export async function personDetailIn(
	client: PoolClient,
	reference: string,
	{ listId, pool = true, includeAuthorId = false }: DetailOptions = {},
) {
	const store = drizzle(client);
	const profile = await profileFor(
		client,
		reference,
		listId,
		pool && moduleEnabled("pool"),
		includeAuthorId,
	);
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
			// main_industries 含展开后的上级行业，详情页仅展示最细层级（叶子行业）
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
		.leftJoin(company, eq(company.name, companyOf(experience.company)))
		// 同一段经历可能同时写在几份可见资料里，时间线上只列一次。
		.where(
			sql`${experience.id} in (select min(same.id) from experience same
				where same.person_id=${profile.person.personId} group by same.content_key)`,
		)
		.orderBy(asc(experience.startDate), asc(experience.id));
	return { ...profile, timeline } satisfies PersonDetail;
}
