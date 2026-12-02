/**
 * 外部招聘候选人幂等批量导入管线。
 *
 * 在语料写者锁（`corpusTransaction`）内运行：按 `person_identity`（`kind = 'candidate_id'`）
 * 或唯一联系特征定位或创建人员，写入 `profile_source`（`source_kind = 'recruiting_batch'`，
 * 无 PDF 原件）、`pool_member`、`person_education`、`experience`、`profile_experience` 及初始说法，
 * 并清理孤儿经历与说法。重复导入同一批次时保留已有经历的身份与解析结果。
 */

import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { ROUND_HAS_EVALUATION } from "#/db/schema";
import {
	asReader,
	authorizedPool,
	lockPoolOperator,
	provisionReader,
} from "#/db/snapshot";
import { contactKeys } from "#/identity/contacts";
import { type Resume, sanitized } from "#/ingestion/resume";
import { recordPeople } from "#/server/audit";
import { educationRank } from "./contract";
import { prunePhrases } from "./phrases";
import type {
	RecruitingBatch,
	RecruitingCandidate,
	RecruitingEducation,
	RecruitingExperience,
	RecruitingInterviewRound,
} from "./recruiting-contract";
import { phrasesOf } from "./route-texts";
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

function topEducation(
	candidate: RecruitingCandidate,
	edList: readonly RecruitingEducation[],
) {
	const best = [...edList].sort(
		(a, b) =>
			(b.education_rank ?? 0) - (a.education_rank ?? 0) ||
			(b.graduation_year ?? 0) - (a.graduation_year ?? 0),
	)[0];
	const compatible =
		!best ||
		(["school", "major", "education_level", "graduation_year"] as const).every(
			(key) => !candidate[key] || !best[key] || candidate[key] === best[key],
		);
	const fallback = compatible ? candidate : undefined;
	const education: RecruitingCandidate["education_level"] =
		best?.education_level || fallback?.education_level || "";
	return {
		education,
		educationRank: educationRank(education),
		school: best?.school || fallback?.school || "",
		major: best?.major || fallback?.major || "",
		graduationYear: best?.graduation_year ?? fallback?.graduation_year ?? null,
		schoolTier: best?.school_tier || fallback?.school_tier || "",
		overseas: best?.overseas_educated ?? fallback?.overseas_educated ?? null,
	};
}

function buildParsed(
	candidate: RecruitingCandidate,
	edList: readonly RecruitingEducation[],
	expList: readonly RecruitingExperience[],
): {
	resume: Resume;
	summary: ReturnType<typeof topEducation>;
} {
	const summary = topEducation(candidate, edList);
	const resume = sanitized({
		name: candidate.name,
		school: summary.school,
		major: summary.major,
		graduationYear: summary.graduationYear,
		schoolTier: summary.schoolTier,
		overseas: summary.overseas,
		recruitment: candidate.recruitment,
		education: summary.education,
		educations: edList.map((ed) => ({
			school: ed.school,
			major: ed.major,
			education: ed.education_level,
			schoolTier: ed.school_tier,
			overseas: ed.overseas_educated,
			start: ed.start,
			end: ed.end,
			graduationYear: ed.graduation_year,
		})),
		contacts: {
			phone: candidate.phone,
			email: candidate.email,
			wechat: candidate.wechat,
		},
		experiences: expList.map((exp) => ({
			type: exp.type,
			company: exp.company,
			title: exp.title,
			description: exp.description,
			start: exp.start,
			end: exp.end,
		})),
	});
	return { resume, summary };
}

async function resolvePersonId(
	c: PoolClient,
	candidate: RecruitingCandidate,
	actorId: string,
	externalId: string,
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
			`候选人 ${candidate.candidate_id} 的编号与联系方式命中多个不同人员，身份冲突`,
		);
	return rows[0]?.person_id ?? null;
}

export async function importRecruitingBatch(
	batch: RecruitingBatch,
	options: RecruitingImportOptions,
): Promise<RecruitingImportSummary> {
	const namespace = `${batch.source.replaceAll("%", "%25").replaceAll(":", "%3A")}:`;
	const batchLabel = options.batchLabel?.trim() || "批量导入档案";
	await provisionReader();
	return corpusTransaction(async (c) => {
		if (!batch.candidates.length) await lockPoolOperator(c, options.actorId);
		const poolRows = (
			await c.query<{ id: string; name: string }>(
				"select id, name from talent_pool",
			)
		).rows;
		const poolByKey = new Map<string, string>();
		for (const row of poolRows) {
			poolByKey.set(row.id, row.id);
			poolByKey.set(row.name, row.id);
		}

		const authorized = new Set<string>();
		for (const candidate of batch.candidates) {
			const id = poolByKey.get(candidate.pool);
			if (!id) throw new Error("找不到目标人才池");
			if (!authorized.has(id)) await authorizedPool(c, options.actorId, id);
			authorized.add(id);
		}

		const educationsByCand = new Map<string, RecruitingEducation[]>();
		for (const ed of batch.educations) {
			const list = educationsByCand.get(ed.candidate_id) ?? [];
			list.push(ed);
			educationsByCand.set(ed.candidate_id, list);
		}
		const experiencesByCand = new Map<string, RecruitingExperience[]>();
		for (const exp of batch.experiences) {
			const list = experiencesByCand.get(exp.candidate_id) ?? [];
			list.push(exp);
			experiencesByCand.set(exp.candidate_id, list);
		}
		const roundsByProcess = new Map<string, RecruitingInterviewRound[]>();
		for (const round of batch.interviewRounds) {
			const list = roundsByProcess.get(round.process_id) ?? [];
			list.push(round);
			roundsByProcess.set(round.process_id, list);
		}

		const createdIds = new Set<string>();
		const updatedIds = new Set<string>();
		const people = new Map<string, string>();
		let experienceCount = 0;
		let educationCount = 0;
		let interviewCount = 0;
		let interviewRoundCount = 0;

		for (const candidate of batch.candidates) {
			const poolId = poolByKey.get(candidate.pool);
			if (!poolId) throw new Error(`找不到目标人才池：${candidate.pool}`);

			const edList = educationsByCand.get(candidate.candidate_id) ?? [];
			const expList = experiencesByCand.get(candidate.candidate_id) ?? [];
			const { resume, summary } = buildParsed(candidate, edList, expList);

			const externalId = namespace + candidate.candidate_id;
			const existingId = await resolvePersonId(
				c,
				candidate,
				options.actorId,
				externalId,
			);
			const personId = existingId ?? randomUUID();
			if (!existingId) {
				await c.query(
					`insert into person(person_id, name, school, major, graduation_year, education_level, education_rank, school_tier, overseas_educated)
					 values($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
					[
						personId,
						resume.name,
						summary.school,
						summary.major,
						summary.graduationYear,
						summary.education,
						summary.educationRank,
						summary.schoolTier,
						summary.overseas,
					],
				);
				createdIds.add(personId);
			}
			people.set(candidate.candidate_id, personId);

			const prior = (
				await c.query<{ id: string; parsed: Resume }>(
					`select id, parsed from profile_source where person_id=$1 and pool_id=$2 and captured_at <= $3::date
				 order by captured_at desc, seq desc limit 1`,
					[personId, poolId, batch.asOf],
				)
			).rows[0];
			if (prior && !batch.hasExperiences)
				resume.experiences = prior.parsed.experiences;
			if (prior && !batch.hasEducations) {
				resume.educations = prior.parsed.educations;
				if (
					resume.educations?.length ||
					!(summary.school || summary.major || summary.education)
				) {
					const {
						school,
						major,
						education,
						graduationYear,
						schoolTier,
						overseas,
					} = prior.parsed;
					Object.assign(resume, {
						school,
						major,
						education,
						graduationYear,
						schoolTier,
						overseas,
					});
				}
			}
			const profile = await c.query<{ id: string }>(
				`insert into profile_source(person_id, source_kind, pool_id, filename, created_by, captured_at, parsed, recruitment)
				 values($1, 'recruiting_batch', $2, $3, $4, $5::date, $6, $7)
				 on conflict (person_id, pool_id) where source_kind = 'recruiting_batch'
				 do update set filename=excluded.filename, created_by=excluded.created_by,
					captured_at=excluded.captured_at, parsed=excluded.parsed, recruitment=excluded.recruitment
				 where profile_source.captured_at <= excluded.captured_at returning id`,
				[
					personId,
					poolId,
					batchLabel,
					options.actorId,
					batch.asOf,
					resume,
					candidate.recruitment,
				],
			);
			const profileId = profile.rows[0]?.id;
			if (!profileId) continue;
			if (existingId) updatedIds.add(personId);

			await c.query(
				`insert into person_identity(person_id, kind, value, origin)
				 values($1, 'candidate_id', $2, $3) on conflict do nothing`,
				[personId, externalId, poolId],
			);
			const latest = await c.query<{ id: string }>(
				`select id from profile_source
				 where person_id = $1 and pool_id = $2
				 order by captured_at desc, seq desc limit 1`,
				[personId, poolId],
			);
			if (latest.rows[0]?.id !== profileId) continue;

			const existingMember = (
				await c.query<{ contacts: Resume["contacts"] }>(
					"select contacts from pool_member where pool_id = $1 and person_id = $2",
					[poolId, personId],
				)
			).rows[0];
			const contacts = {
				phone: resume.contacts.phone || existingMember?.contacts.phone || "",
				email: resume.contacts.email || existingMember?.contacts.email || "",
				wechat: resume.contacts.wechat || existingMember?.contacts.wechat || "",
			};
			await c.query(
				`insert into pool_member(pool_id, person_id, added_by, contacts)
				 values($1, $2, $3, $4)
				 on conflict(pool_id, person_id) do update set contacts = excluded.contacts`,
				[poolId, personId, options.actorId, contacts],
			);

			await c.query(
				"delete from person_identity where person_id = $1 and origin = $2 and kind in ('phone', 'email')",
				[personId, poolId],
			);
			for (const h of contactKeys(contacts)) {
				await c.query(
					`insert into person_identity(person_id, kind, value, origin)
					 values($1, $2, $3, $4) on conflict do nothing`,
					[personId, h.kind, h.value, poolId],
				);
			}

			if (batch.hasEducations) {
				await c.query(
					"delete from person_education where person_id = $1 and origin = $2",
					[personId, poolId],
				);
				for (const ed of edList) {
					await c.query(
						`insert into person_education(person_id, origin, school, major, education_level, education_rank, school_tier, overseas_educated, start_date, end_date, graduation_year)
					 values($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
						[
							personId,
							poolId,
							ed.school,
							ed.major,
							ed.education_level,
							ed.education_rank,
							ed.school_tier,
							ed.overseas_educated,
							ed.start_date,
							ed.end_date,
							ed.graduation_year,
						],
					);
					educationCount++;
				}
			}
			if (!batch.hasExperiences) {
				if (prior && prior.id !== profileId)
					await c.query(
						"update profile_experience set profile_id=$1 where profile_id=$2",
						[profileId, prior.id],
					);
				continue;
			}
			await c.query(
				`delete from profile_experience pe using profile_source s
				 where pe.profile_id = s.id and s.person_id = $1 and s.pool_id = $2`,
				[personId, poolId],
			);
			for (const [idx, exp] of expList.entries()) {
				const cleanExp = resume.experiences[idx];
				const segment = await c.query<{
					id: number;
					derived_identity: string | null;
				}>(
					`insert into experience(person_id, kind, experience_type, company, title, description, start_date, end_date, months)
					 values($1, 'external', $2, $3, $4, $5, $6, $7, $8)
					 on conflict(content_key) do update set months = greatest(experience.months, excluded.months)
					 returning id, derived_identity`,
					[
						personId,
						exp.type,
						cleanExp?.company ?? exp.company,
						cleanExp?.title ?? exp.title,
						cleanExp?.description ?? exp.description,
						exp.start_date,
						exp.end_date,
						exp.months,
					],
				);
				const row = segment.rows[0];
				if (!row) throw new Error("未保存批量导入经历");
				await c.query(
					`insert into profile_experience(profile_id, person_id, experience_id)
					 values($1, $2, $3) on conflict do nothing`,
					[profileId, personId, row.id],
				);
				experienceCount++;
				if (row.derived_identity !== null) continue;
				for (const phrase of phrasesOf(
					{
						kind: "external",
						unemployed: false,
						title: cleanExp?.title ?? exp.title,
						description: cleanExp?.description ?? exp.description,
						seqL1: "",
						seqL2: "",
						seqL3: "",
					},
					null,
				)) {
					await c.query(
						"insert into phrase(text) values($1) on conflict(text_key) do nothing",
						[phrase.text],
					);
					await c.query(
						`insert into experience_phrase(experience_id, route, phrase_id)
						 select $1, $2, id from phrase where text_key = md5($3)
						 on conflict do nothing`,
						[row.id, phrase.route, phrase.text],
					);
				}
			}
			await c.query(
				`delete from experience e
				 where e.person_id = $1 and not exists(select from profile_experience pe where pe.experience_id = e.id)`,
				[personId],
			);
		}

		// 按 (person_id, external_id) 幂等写入本次批次的历史面试流程，并仅刷新该流程的轮次，不删除同一候选人的其他历史流程。
		for (const interview of batch.interviews) {
			const personId = people.get(interview.candidate_id);
			if (!personId)
				throw new Error(
					`找不到历史面试对应的候选人：${interview.candidate_id}`,
				);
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
					namespace + interview.process_id,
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
					batch.asOf,
					batch.hasInterviewRounds,
					interview.explicitMissing,
				],
			);
			const processRowId = upserted.rows[0]?.id;
			if (!processRowId) continue;
			if (!createdIds.has(personId)) updatedIds.add(personId);
			interviewCount++;
			if (!batch.hasInterviewRounds) continue;

			await c.query("delete from interview_round where process_id = $1", [
				processRowId,
			]);
			const rounds = [
				...(roundsByProcess.get(interview.process_id) ?? []),
			].sort((a, b) => a.round_no - b.round_no);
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
				interviewRoundCount++;
			}
		}

		if (batch.hasExperiences && (createdIds.size || updatedIds.size))
			await prunePhrases(c);
		if (createdIds.size > 0) {
			await recordPeople(c, {
				action: "talent-add",
				userId: options.actorId,
				personIds: [...createdIds],
			});
		}
		if (updatedIds.size > 0) {
			await recordPeople(c, {
				action: "talent-link",
				userId: options.actorId,
				personIds: [...updatedIds],
			});
		}

		return {
			created: createdIds.size,
			updated: updatedIds.size,
			experiences: experienceCount,
			educations: educationCount,
			interviews: interviewCount,
			interviewRounds: interviewRoundCount,
			people,
		};
	});
}
