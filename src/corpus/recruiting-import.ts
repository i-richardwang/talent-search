import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { ROUND_HAS_EVALUATION } from "#/db/schema";
import {
	asReader,
	authorizedPool,
	lockPoolOperator,
	provisionReader,
} from "#/db/snapshot";
import { contactKeys } from "#/identity/contacts";
import {
	createProfilePerson,
	isCurrentProfile,
	publishContacts,
	replaceEducations,
	replaceExperiences,
} from "#/ingestion/profile";
import {
	cleanExperience,
	educationSummary,
	type Resume,
} from "#/ingestion/resume";
import { recordPeople } from "#/server/audit";
import { prunePhrases } from "./phrases";
import type {
	RecruitingBatch,
	RecruitingCandidate,
	RecruitingEducation,
	RecruitingExperience,
	RecruitingInterviewRound,
} from "./recruiting-contract";
import { corpusTransaction } from "./session";

type RecruitingImportOptions = {
	actorId: string;
	batchLabel?: string;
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
	const cleaned = jobs?.map((job) => cleanExperience(job, contacts));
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
		experiences: (cleaned ?? []).map(
			({ type, company, title, description, start, end }) => ({
				type,
				company,
				title,
				description,
				start,
				end,
			}),
		),
	};
	return {
		resume,
		schools: schools?.map((ed) => ({
			school: ed.school,
			major: ed.major,
			educationLevel: ed.education_level,
			educationRank: ed.education_rank,
			schoolTier: ed.school_tier,
			overseasEducated: ed.overseas_educated,
			startDate: ed.start_date,
			endDate: ed.end_date,
			graduationYear: ed.graduation_year,
		})),
		jobs: cleaned?.map((job) => ({
			...job,
			experienceType: job.type,
			startDate: job.start_date,
			endDate: job.end_date,
		})),
	};
}

async function authorizedCandidates(
	c: PoolClient,
	actorId: string,
	candidates: RecruitingCandidate[],
) {
	if (!candidates.length) {
		await lockPoolOperator(c, actorId);
		return [];
	}
	const keys = [...new Set(candidates.map((candidate) => candidate.pool))];
	const { rows } = await asReader(c, actorId, () =>
		c.query<{ key: string; id: string }>(
			`select k.key,p.id from unnest($1::text[]) k(key) join talent_pool p on p.id=k.key or p.name=k.key`,
			[keys],
		),
	);
	const pools = new Map<string, string>();
	for (const { key, id } of rows) {
		if (pools.has(key)) throw new Error("目标人才池名称与编号冲突");
		pools.set(key, id);
	}
	const targets = candidates.map((candidate) => {
		const poolId = pools.get(candidate.pool);
		if (!poolId) throw new Error("找不到这个人才池");
		return { candidate, poolId };
	});
	for (const id of new Set(targets.map((t) => t.poolId)))
		await authorizedPool(c, actorId, id);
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
	poolId: string;
	actorId: string;
	asOf: string;
	batchLabel: string;
	externalId: string;
};
async function saveBatchVersion(
	c: PoolClient,
	target: CandidateProfile,
	resume: Resume,
) {
	const { personId, poolId, actorId, asOf, batchLabel } = target;
	const profile = await c.query<{ id: string }>(
		`insert into profile_source(person_id, source_kind, pool_id, filename, created_by, captured_at, parsed, recruitment)
		 values($1, 'recruiting_batch', $2, $3, $4, $5::date, $6, $7)
		 on conflict (person_id, pool_id) where source_kind = 'recruiting_batch'
		 do update set filename=excluded.filename, created_by=excluded.created_by,
			captured_at=excluded.captured_at, parsed=excluded.parsed, recruitment=excluded.recruitment
		 where profile_source.captured_at <= excluded.captured_at returning id`,
		[personId, poolId, batchLabel, actorId, asOf, resume, resume.recruitment],
	);
	return profile.rows[0]?.id;
}

async function previousProfile(c: PoolClient, target: CandidateProfile) {
	const { personId, poolId, asOf } = target;
	return (
		await c.query<{ id: string; parsed: Resume }>(
			`select id,parsed from profile_source where person_id=$1 and pool_id=$2 and captured_at <= $3::date
			 order by captured_at desc,seq desc limit 1`,
			[personId, poolId, asOf],
		)
	).rows[0];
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
	const { personId, poolId, actorId, externalId } = target;
	const { resume, schools, jobs } = incoming;
	const prior =
		!schools || !jobs ? await previousProfile(c, target) : undefined;
	if (prior) inheritSections(incoming, prior.parsed);
	const profileId = await saveBatchVersion(c, target, resume);
	if (!profileId) return "stale";
	await c.query(
		`insert into person_identity(person_id, kind, value, origin)
		 values($1, 'candidate_id', $2, $3) on conflict do nothing`,
		[personId, externalId, poolId],
	);
	if (!(await isCurrentProfile(c, personId, poolId, profileId)))
		return "historical";
	await publishContacts(c, personId, poolId, actorId, resume.contacts);
	if (schools) await replaceEducations(c, personId, poolId, schools);
	if (jobs) await replaceExperiences(c, personId, poolId, profileId, jobs);
	else if (prior && prior.id !== profileId)
		await c.query(
			"update profile_experience set profile_id=$1 where profile_id=$2",
			[profileId, prior.id],
		);
	return "current";
}

async function saveInterview(
	c: PoolClient,
	personId: string,
	externalId: string,
	asOf: string,
	interview: RecruitingBatch["interviews"][number],
	rounds: RecruitingInterviewRound[] | undefined,
) {
	const upserted = await c.query<{ id: number }>(
		`insert into interview_process(
			person_id, external_id, recruitment, job_title, job_seq_l1, job_seq_l2,
			target_level, applied_at, ended_at, outcome, outcome_reason,
			overall_score, evaluation_missing, captured_at
		)
		values($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::date)
		on conflict(person_id, external_id) do update set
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
	const counts = {
		experiences: 0,
		educations: 0,
	};
	for (const [index, { candidate, poolId }] of targets.entries()) {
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
		const personId = existing ?? (await createProfilePerson(c, profile.resume));
		people.set(candidate.candidate_id, personId);
		const version = await saveCandidateProfile(
			c,
			{
				personId,
				poolId,
				actorId,
				asOf: batch.asOf,
				batchLabel,
				externalId,
			},
			profile,
		);
		if (!existing) created.add(personId);
		else if (version !== "stale") updated.add(personId);
		if (version === "current") {
			counts.educations += profile.schools?.length ?? 0;
			counts.experiences += profile.jobs?.length ?? 0;
		}
	}
	return { people, created, updated, ...counts };
}

async function importInterviews(
	c: PoolClient,
	batch: RecruitingBatch,
	namespace: string,
	people: Map<string, string>,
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
		if (!personId) throw new Error("面试流程缺少对应候选人");
		const processRounds = rounds(interview.process_id);
		const saved = await saveInterview(
			c,
			personId,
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
	const batchLabel = options.batchLabel?.trim() || "批量导入档案";
	await provisionReader();
	return corpusTransaction(async (c) => {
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
		);
		const updated = new Set([...profiles.updated, ...interviews.updated]);
		for (const id of profiles.created) updated.delete(id);
		if (batch.hasExperiences && (profiles.created.size || updated.size))
			await prunePhrases(c);
		await recordPeople(c, {
			action: "talent-add",
			userId: options.actorId,
			personIds: [...profiles.created],
		});
		await recordPeople(c, {
			action: "talent-link",
			userId: options.actorId,
			personIds: [...updated],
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
}
