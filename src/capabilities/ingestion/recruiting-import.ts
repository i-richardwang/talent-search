import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import {
	linkPhrases,
	type PhraseLink,
	pruneOrphanPhrases,
} from "#/capabilities/corpus/phrases";
import { type AuditOrigin, SYSTEM_ORIGIN } from "#/kernel/audit";
import {
	assertPublishable,
	cleanExperience,
	educationSummary,
	type Resume,
} from "#/kernel/resume";
import { type ProfileRange, profileRangeOf } from "#/kernel/visibility";
import { recordPeople } from "#/platform/audit/audit";
import { contactKeys } from "#/platform/db/identity-keys";
import { identityLock, phraseSharedLock } from "#/platform/db/locks";
import { ROUND_HAS_EVALUATION } from "#/platform/db/schema";
import {
	asReader,
	authorizedRange,
	lockPoolOperator,
} from "#/platform/db/snapshot";
import { withTransaction } from "#/platform/db/transaction";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import {
	createPerson,
	isLatestInRange,
	mergeContacts,
	PROJECTED_COLUMNS,
	PROJECTED_EXCLUDED,
	priorInRange,
	projected,
	projectedParams,
	switchRange,
} from "./profile";
import type {
	RecruitingBatch,
	RecruitingCandidate,
	RecruitingEducation,
	RecruitingExperience,
	RecruitingInterviewRound,
} from "./recruiting-contract";

type RecruitingImportOptions = {
	actorId: string;
	batchLabel?: string;
	/** 经由的入口，缺省为命令行。 */
	origin?: AuditOrigin;
};

type RecruitingImportSummary = {
	created: number;
	updated: number;
	experiences: number;
	educations: number;
	interviews: number;
	interviewRounds: number;
	people: Map<string, string>;
};

function educationOf(row: RecruitingCandidate | RecruitingEducation) {
	return {
		school: row.school,
		major: row.major,
		education: row.education_level,
		graduationYear: row.graduation_year,
		schoolTier: row.school_tier,
		overseas: row.overseas_educated,
	};
}

function prepareProfile(
	candidate: RecruitingCandidate,
	schools: RecruitingEducation[] | undefined,
	jobs: RecruitingExperience[] | undefined,
) {
	const contacts = {
		phone: candidate.phone,
		email: candidate.email,
		wechat: candidate.wechat,
	};
	const educations = schools?.map((ed) => ({
		...educationOf(ed),
		start: ed.start,
		end: ed.end,
	}));
	const resume: Resume = {
		name: candidate.name,
		recruitment: candidate.recruitment,
		...educationSummary(educationOf(candidate), educations),
		educations: educations ?? [],
		contacts,
		experiences: (jobs ?? []).map((job) => {
			const { type, company, title, description, start, end } = cleanExperience(
				job,
				contacts,
			);
			return { type, company, title, description, start, end };
		}),
	};
	return { resume, schools, jobs };
}

async function authorizedCandidates(
	c: PoolClient,
	actorId: string,
	candidates: RecruitingCandidate[],
) {
	assertModuleEnabled("pool");
	if (!candidates.length) {
		await lockPoolOperator(c, actorId);
		return [];
	}
	const targets = candidates.map((candidate) => ({
		candidate,
		range: profileRangeOf(candidate.visibility, candidate.org_path),
	}));
	const ranges = new Map(
		targets.map(({ range }) => [`${range.visibility}:${range.orgPath}`, range]),
	);
	for (const range of ranges.values()) await authorizedRange(c, actorId, range);
	return targets;
}

async function resolvePersonId(
	c: PoolClient,
	candidate: RecruitingCandidate,
	actorId: string,
	externalId: string,
	row: number,
): Promise<string | null> {
	const keys = [
		...contactKeys(candidate),
		{ kind: "candidate_id", value: externalId },
	];
	const { rows } = await asReader(c, actorId, () =>
		c.query<{ person_id: string }>(
			`select distinct person_id from unnest($1::text[], $2::text[]) as key(kind,value)
			 join person_identity using(kind,value)`,
			[keys.map((k) => k.kind), keys.map((k) => k.value)],
		),
	);
	if (rows.length > 1)
		throw new Error(
			`candidates 第 ${row} 行的编号与联系方式命中多个不同人员，身份冲突`,
		);
	return rows[0]?.person_id ?? null;
}

type CandidateProfile = {
	personId: string;
	range: ProfileRange;
	actorId: string;
	asOf: string;
	batchLabel: string;
	externalId: string;
};
/**
 * 同一来源系统的同一候选人编号在同一可见范围内只有一份资料，再次导入更新这一份；
 * 别的来源系统或别的编号各有各的资料，互不覆盖。库里的版本更新时不改动，fresh 为 false。
 */
async function saveBatchVersion(
	c: PoolClient,
	target: CandidateProfile,
	resume: Resume,
) {
	const { personId, range, actorId, asOf, batchLabel, externalId } = target;
	const key = [personId, range.visibility, range.orgPath, externalId];
	const saved = await c.query<{ id: string }>(
		`insert into profile_source(person_id, source_kind, visibility, org_path, batch_key, active, filename, created_by,
			captured_at, captured_day, ${PROJECTED_COLUMNS})
		 values($1, 'recruiting_batch', $2, $3, $4, false, $5, $6, $7::date, $7::date, ${projectedParams(8)})
		 on conflict (person_id, visibility, (coalesce(org_path, '')), batch_key) where source_kind = 'recruiting_batch'
		 do update set filename=excluded.filename, created_by=excluded.created_by,
			captured_at=excluded.captured_at, captured_day=excluded.captured_day,
			(${PROJECTED_COLUMNS})=(${PROJECTED_EXCLUDED})
		 where profile_source.captured_at <= excluded.captured_at returning id`,
		[...key, batchLabel, actorId, asOf, ...projected(resume)],
	);
	if (saved.rows[0]) return { id: saved.rows[0].id, fresh: true };
	const kept = await c.query<{ id: string }>(
		`select id from profile_source where person_id=$1 and source_kind='recruiting_batch'
		 and visibility=$2 and org_path is not distinct from $3 and batch_key=$4`,
		key,
	);
	if (!kept.rows[0]) throw new Error("未保存招聘资料");
	return { id: kept.rows[0].id, fresh: false };
}

function inheritSections(
	incoming: ReturnType<typeof prepareProfile>,
	prior: Resume,
) {
	const { resume, schools, jobs } = incoming;
	if (!jobs) resume.experiences = prior.experiences;
	if (schools) return;
	resume.educations = prior.educations;
	if (
		prior.educations?.length ||
		!(resume.school || resume.major || resume.education)
	) {
		resume.school = prior.school;
		resume.major = prior.major;
		resume.education = prior.education;
		resume.graduationYear = prior.graduationYear;
		resume.schoolTier = prior.schoolTier;
		resume.overseas = prior.overseas;
	}
}

async function saveCandidateProfile(
	c: PoolClient,
	target: CandidateProfile,
	incoming: ReturnType<typeof prepareProfile>,
) {
	const { personId, range, asOf, externalId } = target;
	const { resume } = incoming;
	const prior = await priorInRange(c, personId, range, asOf);
	if (prior) inheritSections(incoming, prior.parsed);
	resume.contacts = mergeContacts(resume.contacts, prior?.parsed.contacts);
	assertPublishable(resume, asOf);
	const source = await saveBatchVersion(c, target, resume);
	if (!source.fresh)
		return { sourceId: source.id, version: "stale" as const, links: [] };
	await c.query(
		`insert into person_identity(source_id, person_id, kind, value)
		 values($1, $2, 'candidate_id', $3) on conflict do nothing`,
		[source.id, personId, externalId],
	);
	if (!(await isLatestInRange(c, personId, range, source.id)))
		return { sourceId: source.id, version: "historical" as const, links: [] };
	const { links } = await switchRange(c, personId, range);
	return { sourceId: source.id, version: "current" as const, links };
}

async function saveInterview(
	c: PoolClient,
	personId: string,
	sourceId: string,
	externalId: string,
	asOf: string,
	interview: RecruitingBatch["interviews"][number],
	rounds: RecruitingInterviewRound[] | undefined,
) {
	const upserted = await c.query<{ id: number }>(
		`insert into interview_process(
			person_id, external_id, recruitment, job_title, job_seq_l1, job_seq_l2,
			target_level, applied_at, ended_at, outcome, outcome_reason,
			overall_score, evaluation_missing, captured_at, source_id
		)
		values($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::date, $17)
		on conflict(source_id, external_id) do update set
			recruitment = excluded.recruitment,
			job_title = excluded.job_title,
			job_seq_l1 = excluded.job_seq_l1,
			job_seq_l2 = excluded.job_seq_l2,
			target_level = excluded.target_level,
			applied_at = excluded.applied_at,
			ended_at = excluded.ended_at,
			outcome = excluded.outcome,
			outcome_reason = excluded.outcome_reason,
			overall_score = excluded.overall_score,
			captured_at = excluded.captured_at,
			evaluation_missing = excluded.evaluation_missing and ($15 or $16 or not exists (
				select from interview_round ir where ir.process_id = interview_process.id and (${ROUND_HAS_EVALUATION})))
		where interview_process.captured_at is null or interview_process.captured_at <= excluded.captured_at
		returning id`,
		[
			personId,
			externalId,
			interview.recruitment,
			interview.job_title,
			interview.job_seq_l1,
			interview.job_seq_l2,
			interview.target_level,
			interview.applied_at,
			interview.ended_at,
			interview.outcome,
			interview.outcome_reason,
			interview.overall_score,
			interview.evaluation_missing,
			asOf,
			rounds !== undefined,
			interview.explicitMissing,
			sourceId,
		],
	);
	const processRowId = upserted.rows[0]?.id;
	if (!processRowId) return false;
	if (!rounds) return true;
	await c.query("delete from interview_round where process_id = $1", [
		processRowId,
	]);

	for (const round of rounds) {
		await c.query(
			`insert into interview_round(
				process_id, person_id, round_no, round_name, interviewed_at,
				result, round_score, dimension_scores, comment, strengths, weaknesses, risks
			)
			values($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
			[
				processRowId,
				personId,
				round.round_no,
				round.round_name,
				round.interviewed_at,
				round.result,
				round.round_score,
				round.dimension_scores,
				round.comment,
				round.strengths,
				round.weaknesses,
				round.risks,
			],
		);
	}
	return true;
}

function childrenByParent<T>(
	rows: T[],
	provided: boolean,
	parent: (row: T) => string,
) {
	const grouped = Map.groupBy(rows, parent);
	return (id: string) => (provided ? (grouped.get(id) ?? []) : undefined);
}

async function importProfiles(
	c: PoolClient,
	batch: RecruitingBatch,
	namespace: string,
	actorId: string,
	batchLabel: string,
) {
	const targets = await authorizedCandidates(c, actorId, batch.candidates);
	const educations = childrenByParent(
		batch.educations,
		batch.hasEducations,
		(ed) => ed.candidate_id,
	);
	const experiences = childrenByParent(
		batch.experiences,
		batch.hasExperiences,
		(e) => e.candidate_id,
	);
	const created = new Set<string>();
	const updated = new Set<string>();
	const people = new Map<string, string>();
	const sources = new Map<string, string>();
	const phrases: PhraseLink[] = [];
	const counts = {
		experiences: 0,
		educations: 0,
	};
	for (const [index, { candidate, range }] of targets.entries()) {
		const externalId = namespace + candidate.candidate_id;
		const profile = prepareProfile(
			candidate,
			educations(candidate.candidate_id),
			experiences(candidate.candidate_id),
		);
		const existing = await resolvePersonId(
			c,
			candidate,
			actorId,
			externalId,
			index + 1,
		);
		const personId = existing ?? (await createPerson(c));
		people.set(candidate.candidate_id, personId);
		const { sourceId, version, links } = await saveCandidateProfile(
			c,
			{
				personId,
				range,
				actorId,
				asOf: batch.asOf,
				batchLabel,
				externalId,
			},
			profile,
		);
		sources.set(candidate.candidate_id, sourceId);
		phrases.push(...links);
		if (!existing) created.add(personId);
		else if (version !== "stale") updated.add(personId);
		if (version === "current") {
			counts.educations += profile.schools?.length ?? 0;
			counts.experiences += profile.jobs?.length ?? 0;
		}
	}
	await linkPhrases(c, phrases);
	return { people, sources, created, updated, ...counts };
}

async function importInterviews(
	c: PoolClient,
	batch: RecruitingBatch,
	namespace: string,
	people: Map<string, string>,
	sources: Map<string, string>,
) {
	const rounds = childrenByParent(
		batch.interviewRounds,
		batch.hasInterviewRounds,
		(r) => r.process_id,
	);
	const updated = new Set<string>();
	const counts = { interviews: 0, interviewRounds: 0 };
	for (const interview of batch.interviews) {
		const personId = people.get(interview.candidate_id);
		const sourceId = sources.get(interview.candidate_id);
		if (!personId || !sourceId) throw new Error("面试流程缺少对应候选人");
		const processRounds = rounds(interview.process_id);
		const saved = await saveInterview(
			c,
			personId,
			sourceId,
			namespace + interview.process_id,
			batch.asOf,
			interview,
			processRounds,
		);
		if (!saved) continue;
		updated.add(personId);
		counts.interviews++;
		counts.interviewRounds += processRounds?.length ?? 0;
	}
	return { ...counts, updated };
}

export async function importRecruitingBatch(
	batch: RecruitingBatch,
	options: RecruitingImportOptions,
): Promise<RecruitingImportSummary> {
	const namespace = `${batch.source.replaceAll("%", "%25").replaceAll(":", "%3A")}:`;
	const { origin = SYSTEM_ORIGIN } = options;
	const batchLabel = options.batchLabel?.trim() || "批量导入档案";
	const summary = await withTransaction(async (c) => {
		await identityLock(c);
		await phraseSharedLock(c);
		const profiles = await importProfiles(
			c,
			batch,
			namespace,
			options.actorId,
			batchLabel,
		);
		const interviews = await importInterviews(
			c,
			batch,
			namespace,
			profiles.people,
			profiles.sources,
		);
		const updated = new Set([...profiles.updated, ...interviews.updated]);
		for (const id of profiles.created) updated.delete(id);
		await recordPeople(c, {
			action: "talent-add",
			userId: options.actorId,
			personIds: [...profiles.created],
			origin,
		});
		await recordPeople(c, {
			action: "talent-link",
			userId: options.actorId,
			personIds: [...updated],
			origin,
		});
		return {
			people: profiles.people,
			created: profiles.created.size,
			updated: updated.size,
			experiences: profiles.experiences,
			educations: profiles.educations,
			interviews: interviews.interviews,
			interviewRounds: interviews.interviewRounds,
		};
	});
	if (batch.hasExperiences && summary.created + summary.updated > 0)
		await pruneOrphanPhrases();
	return summary;
}
