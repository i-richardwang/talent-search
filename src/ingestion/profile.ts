import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { educationRank } from "#/corpus/contract";
import { phraseContentSql } from "#/corpus/phrases";
import { phrasesOf } from "#/corpus/route-texts";
import { contactKeys } from "#/identity/contacts";
import type { educationRowsOf, periods, Resume } from "./resume";

export async function isCurrentProfile(
	c: PoolClient,
	personId: string,
	poolId: string,
	profileId: string,
) {
	const latest = await c.query<{ id: string }>(
		"select id from profile_source where person_id=$1 and pool_id=$2 order by captured_at desc,seq desc limit 1",
		[personId, poolId],
	);

	return latest.rows[0]?.id === profileId;
}

export async function createProfilePerson(c: PoolClient, r: Resume) {
	const id = randomUUID();
	await c.query(
		"insert into person(person_id,name,school,major,graduation_year,education_level,education_rank,school_tier,overseas_educated) values($1,$2,$3,$4,$5,$6,$7,$8,$9)",
		[
			id,
			r.name,
			r.school,
			r.major?.trim() ?? "",
			r.graduationYear ?? null,
			r.education,
			educationRank(r.education),
			r.schoolTier?.trim() ?? "",
			r.overseas ?? null,
		],
	);

	return id;
}

export async function publishContacts(
	c: PoolClient,
	personId: string,
	poolId: string,
	actorId: string,
	incoming: Resume["contacts"],
) {
	const member = (
		await c.query<{ contacts: Resume["contacts"] }>(
			"select contacts from pool_member where pool_id=$1 and person_id=$2",
			[poolId, personId],
		)
	).rows[0];
	const contacts = {
		phone: incoming.phone || member?.contacts.phone || "",
		email: incoming.email || member?.contacts.email || "",
		wechat: incoming.wechat || member?.contacts.wechat || "",
	};
	await c.query(
		`insert into pool_member(pool_id,person_id,added_by,contacts) values($1,$2,$3,$4)
			on conflict(pool_id,person_id) do update set contacts=excluded.contacts`,
		[poolId, personId, actorId, contacts],
	);
	await c.query(
		"delete from person_identity where person_id=$1 and origin=$2 and kind in ('phone','email')",
		[personId, poolId],
	);
	for (const h of contactKeys(contacts))
		await c.query(
			"insert into person_identity(person_id,kind,value,origin) values($1,$2,$3,$4) on conflict do nothing",
			[personId, h.kind, h.value, poolId],
		);
}

export async function replaceEducations(
	c: PoolClient,
	personId: string,
	poolId: string,
	rows: ReturnType<typeof educationRowsOf>,
) {
	await c.query(
		"delete from person_education where person_id=$1 and origin=$2",
		[personId, poolId],
	);
	for (const ed of rows)
		await c.query(
			`insert into person_education(person_id,origin,school,major,education_level,education_rank,school_tier,overseas_educated,start_date,end_date,graduation_year)
			values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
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
}

type ProfileExperience = Pick<
	ReturnType<typeof periods>[number],
	| "experienceType"
	| "company"
	| "title"
	| "description"
	| "startDate"
	| "endDate"
	| "months"
>;

export async function replaceExperiences(
	c: PoolClient,
	personId: string,
	poolId: string,
	profileId: string,
	work: ProfileExperience[],
) {
	// 同池仅保留最新资料的检索经历关联，旧版 profile_source 原件继续留存供核对。
	await c.query(
		"delete from profile_experience pe using profile_source s where pe.profile_id=s.id and s.person_id=$1 and s.pool_id=$2",
		[personId, poolId],
	);
	for (const e of work) {
		const segment = await c.query<{
			id: number;
			extract_version: number | null;
		}>(
			`insert into experience(person_id,kind,experience_type,company,title,description,start_date,end_date,months)
			values($1,'external',$2,$3,$4,$5,$6,$7,$8) on conflict(content_key) do update set months=greatest(experience.months,excluded.months) returning id,extract_version`,
			[
				personId,
				e.experienceType,
				e.company,
				e.title,
				e.description,
				e.startDate,
				e.endDate,
				e.months,
			],
		);
		const row = segment.rows[0];
		if (!row) throw new Error("未保存经历");
		await c.query(
			"insert into profile_experience(profile_id,person_id,experience_id) values($1,$2,$3) on conflict do nothing",
			[profileId, personId, row.id],
		);
		if (row.extract_version !== null) continue;
		for (const p of phrasesOf(
			{
				...e,
				kind: "external",
				unemployed: false,
				seqL1: "",
				seqL2: "",
				seqL3: "",
			},
			null,
		)) {
			await c.query(
				"insert into phrase(text) values($1) on conflict(text_key) do nothing",
				[p.text],
			);
			await c.query(
				"insert into experience_phrase(experience_id,route,phrase_id) select $1,$2,id from phrase where text_key=md5($3) on conflict do nothing",
				[row.id, p.route, p.text],
			);
		}
		await c.query(
			`update experience e set extract_content_hash=${phraseContentSql}
			 where e.id=$1 and e.extract_content_hash is null`,
			[row.id],
		);
	}
	await c.query(
		"delete from experience e where e.person_id=$1 and not exists(select from profile_experience p where p.experience_id=e.id)",
		[personId],
	);
}
