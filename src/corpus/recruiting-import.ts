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
	const education: RecruitingCandidate["education_level"] =
		candidate.education_level || best?.education_level || "";
	return {
		education,
		educationRank: educationRank(education),
		school: candidate.school || best?.school || "",
		major: candidate.major || best?.major || "",
		graduationYear: candidate.graduation_year ?? best?.graduation_year ?? null,
		schoolTier: candidate.school_tier || best?.school_tier || "",
		overseas: candidate.overseas_educated ?? best?.overseas_educated ?? null,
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
	poolId: string,
): Promise<string | null> {
	const byCandidateId = await c.query<{ person_id: string }>(
		`select person_id from person_identity
		 where kind = 'candidate_id' and value = $1
		 order by (origin = $2) desc, person_id
		 limit 1`,
		[candidate.candidate_id, poolId],
	);
	if (byCandidateId.rows[0]?.person_id) return byCandidateId.rows[0].person_id;

	const hashes = contactKeys({
		phone: candidate.phone,
		email: candidate.email,
	});
	if (hashes.length === 0) return null;
	const keys = hashes.map((h) => `${h.kind}:${h.value}`);
	const byContacts = await c.query<{ person_id: string }>(
		`select distinct person_id from person_identity
		 where (kind || ':' || value) = any($1::text[])`,
		[keys],
	);
	if (byContacts.rows.length === 1)
		return byContacts.rows[0]?.person_id ?? null;
	return null;
}

export async function importRecruitingBatch(
	batch: RecruitingBatch,
	options: RecruitingImportOptions,
): Promise<RecruitingImportSummary> {
	const batchLabel = options.batchLabel?.trim() || "批量导入档案";
	return corpusTransaction(async (c) => {
		const actor = await c.query<{ id: string }>(
			"select id from auth_user where id = $1 and banned is not true",
			[options.actorId],
		);
		if (!actor.rowCount) throw new Error(`找不到操作账号：${options.actorId}`);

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

		const createdIds: string[] = [];
		const updatedIds: string[] = [];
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

			const existingId = await resolvePersonId(c, candidate, poolId);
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
				createdIds.push(personId);
			} else {
				updatedIds.push(personId);
			}
			people.set(candidate.candidate_id, personId);

			const existingSource = await c.query<{ id: string }>(
				`select id from profile_source
				 where person_id = $1 and pool_id = $2 and source_kind = 'recruiting_batch'
				 limit 1`,
				[personId, poolId],
			);
			let profileId: string;
			if (existingSource.rows[0]?.id) {
				profileId = existingSource.rows[0].id;
				await c.query(
					`update profile_source
					 set parsed = $2, recruitment = $3, filename = $4, created_by = $5, captured_at = $6::date
					 where id = $1`,
					[
						profileId,
						resume,
						candidate.recruitment,
						batchLabel,
						options.actorId,
						batch.asOf,
					],
				);
			} else {
				const inserted = await c.query<{ id: string }>(
					`insert into profile_source(person_id, source_kind, pool_id, resume_file_id, filename, created_by, captured_at, parsed, recruitment)
					 values($1, 'recruiting_batch', $2, null, $3, $4, $5::date, $6, $7)
					 returning id`,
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
				const createdProfileId = inserted.rows[0]?.id;
				if (!createdProfileId) throw new Error("未创建批量导入资料");
				profileId = createdProfileId;
			}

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
			await c.query(
				`insert into person_identity(person_id, kind, value, origin)
				 values($1, 'candidate_id', $2, $3) on conflict do nothing`,
				[personId, candidate.candidate_id, poolId],
			);
			for (const h of contactKeys(contacts)) {
				await c.query(
					`insert into person_identity(person_id, kind, value, origin)
					 values($1, $2, $3, $4) on conflict do nothing`,
					[personId, h.kind, h.value, poolId],
				);
			}

			const latest = await c.query<{ id: string }>(
				`select id from profile_source
				 where person_id = $1 and pool_id = $2
				 order by captured_at desc, seq desc limit 1`,
				[personId, poolId],
			);
			if (latest.rows[0]?.id !== profileId) continue;

			await c.query(
				"delete from person_education where person_id = $1 and origin = $2",
				[personId, poolId],
			);
			const edRows =
				edList.length > 0
					? edList.map((ed) => ({
							school: ed.school,
							major: ed.major,
							educationLevel: ed.education_level,
							educationRank: ed.education_rank,
							schoolTier: ed.school_tier,
							overseasEducated: ed.overseas_educated,
							startDate: ed.start_date,
							endDate: ed.end_date,
							graduationYear: ed.graduation_year,
						}))
					: summary.school || summary.major || summary.education
						? [
								{
									school: summary.school,
									major: summary.major,
									educationLevel: summary.education,
									educationRank: summary.educationRank,
									schoolTier: summary.schoolTier,
									overseasEducated: summary.overseas,
									startDate: null,
									endDate: null,
									graduationYear: summary.graduationYear,
								},
							]
						: [];
			for (const ed of edRows) {
				await c.query(
					`insert into person_education(person_id, origin, school, major, education_level, education_rank, school_tier, overseas_educated, start_date, end_date, graduation_year)
					 values($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
					[
						personId,
						poolId,
						ed.school,
						ed.major,
						ed.educationLevel,
						ed.educationRank,
						ed.schoolTier,
						ed.overseasEducated,
						ed.startDate,
						ed.endDate,
						ed.graduationYear,
					],
				);
				educationCount++;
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
					overall_score, evaluation_missing
				)
				values($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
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
					evaluation_missing = excluded.evaluation_missing
				returning id`,
				[
					personId,
					interview.process_id,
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
				],
			);
			const processRowId = upserted.rows[0]?.id;
			if (!processRowId) throw new Error("未保存历史面试流程");
			interviewCount++;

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

		await prunePhrases(c);
		if (createdIds.length > 0) {
			await recordPeople(c, {
				action: "talent-add",
				userId: options.actorId,
				personIds: [...new Set(createdIds)],
			});
		}
		if (updatedIds.length > 0) {
			await recordPeople(c, {
				action: "talent-link",
				userId: options.actorId,
				personIds: [...new Set(updatedIds)],
			});
		}

		return {
			created: createdIds.length,
			updated: updatedIds.length,
			experiences: experienceCount,
			educations: educationCount,
			interviews: interviewCount,
			interviewRounds: interviewRoundCount,
			people,
		};
	});
}
