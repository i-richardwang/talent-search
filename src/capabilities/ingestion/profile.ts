import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { phraseContentSql } from "#/capabilities/corpus/phrases";
import { phrasesOf } from "#/capabilities/corpus/route-texts";
import { educationRank } from "#/kernel/education";
import { educationSegmentsOf, periods, type Resume } from "#/kernel/resume";
import type { ProfileRange } from "#/kernel/visibility";
import { contactKeys } from "./contacts";

const IN_RANGE =
	"person_id=$1 and visibility=$2 and org_path is not distinct from $3";
const rangeArgs = (personId: string, range: ProfileRange) => [
	personId,
	range.visibility,
	range.orgPath,
];
const WANTED_EDUCATION = `jsonb_to_recordset($4::jsonb) w(school text,major text,"educationLevel" text,"educationRank" int,
	"schoolTier" text,"overseasEducated" boolean,"startDate" date,"endDate" date,"graduationYear" int)`;
const SAME_EDUCATION = `(ed.school,ed.major,ed.education_level,ed.education_rank,ed.school_tier,ed.overseas_educated,ed.start_date,ed.end_date,ed.graduation_year)
	is not distinct from (w.school,w.major,w."educationLevel",w."educationRank",w."schoolTier",w."overseasEducated",w."startDate",w."endDate",w."graduationYear")`;
// PDF 资料按导入任务的 UTC 登记日解析；招聘批次的采集日按 date 参数写入，须按会话时区还原。
const PROFILE_DAY = `case source_kind when 'recruiting_batch' then to_char(captured_at,'YYYY-MM-DD')
	else to_char(captured_at at time zone 'UTC','YYYY-MM-DD') end`;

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

/** 同一可见范围内采集时间不晚于 capturedAt 的最近一版资料。 */
export async function priorInRange(
	c: PoolClient,
	personId: string,
	range: ProfileRange,
	capturedAt: string | Date,
) {
	const { rows } = await c.query<{ id: string; parsed: Resume }>(
		`select id,parsed from profile_source where ${IN_RANGE} and captured_at <= $4::timestamptz
		 order by captured_at desc,seq desc limit 1`,
		[...rangeArgs(personId, range), capturedAt],
	);
	return rows[0];
}

/** 新版未填的联系方式沿用同一可见范围内的上一版，删除新版后上一版仍保有完整联系方式。 */
export function mergeContacts(
	incoming: Resume["contacts"],
	prior: Resume["contacts"] | undefined,
): Resume["contacts"] {
	return {
		phone: incoming.phone || prior?.phone || "",
		email: incoming.email || prior?.email || "",
		wechat: incoming.wechat || prior?.wechat || "",
	};
}

export async function isLatestInRange(
	c: PoolClient,
	personId: string,
	range: ProfileRange,
	profileId: string,
) {
	const latest = await c.query<{ id: string }>(
		`select id from profile_source where ${IN_RANGE} order by captured_at desc,seq desc limit 1`,
		rangeArgs(personId, range),
	);
	return latest.rows[0]?.id === profileId;
}

/**
 * 以可见范围内最新一版资料重建检索经历、教育与联系方式身份；旧版资料原件继续留存供核对。
 * 最新一版被删除后调用即回退到剩余的最新一版，没有剩余资料时清空该范围的派生数据。
 * needsDerive 表示写入了尚未解析的经历段，调用方据此唤醒经历解析。
 */
export async function activateRange(
	c: PoolClient,
	personId: string,
	range: ProfileRange,
): Promise<{ needsDerive: boolean }> {
	const args = rangeArgs(personId, range);
	const {
		rows: [latest],
	} = await c.query<{ id: string; parsed: Resume; day: string }>(
		`select id,parsed,${PROFILE_DAY} as day from profile_source where ${IN_RANGE}
		 order by captured_at desc,seq desc limit 1`,
		args,
	);
	const contacts = latest ? contactKeys(latest.parsed.contacts) : [];
	await c.query(
		`delete from person_identity i where ${IN_RANGE} and kind in ('phone','email')
		 and not exists(select from unnest($4::text[],$5::text[]) w(kind,value) where w.kind=i.kind and w.value=i.value)`,
		[...args, contacts.map((h) => h.kind), contacts.map((h) => h.value)],
	);
	await c.query(
		`insert into person_identity(person_id,kind,value,visibility,org_path)
		 select $1,w.kind,w.value,$2,$3 from unnest($4::text[],$5::text[]) w(kind,value) on conflict do nothing`,
		[...args, contacts.map((h) => h.kind), contacts.map((h) => h.value)],
	);
	const educations = JSON.stringify(
		latest ? educationSegmentsOf(latest.parsed) : [],
	);
	await c.query(
		`delete from person_education ed where ${IN_RANGE} and not exists(
		   select from ${WANTED_EDUCATION} where ${SAME_EDUCATION})`,
		[...args, educations],
	);
	await c.query(
		`insert into person_education(person_id,visibility,org_path,school,major,education_level,education_rank,school_tier,overseas_educated,start_date,end_date,graduation_year)
		 select $1,$2,$3,w.school,w.major,w."educationLevel",w."educationRank",w."schoolTier",w."overseasEducated",w."startDate",w."endDate",w."graduationYear"
		 from ${WANTED_EDUCATION}
		 where not exists(select from person_education ed where ${IN_RANGE} and ${SAME_EDUCATION})`,
		[...args, educations],
	);
	await c.query(
		`delete from profile_experience pe using profile_source s where pe.profile_id=s.id
		 and s.person_id=$1 and s.visibility=$2 and s.org_path is not distinct from $3
		 and s.id is distinct from $4`,
		[...args, latest?.id ?? null],
	);
	let needsDerive = false;
	if (latest) {
		const linked = await linkExperiences(
			c,
			personId,
			latest.id,
			periods(latest.parsed, latest.day),
		);
		needsDerive = linked.needsDerive;
		await c.query(
			"delete from profile_experience where profile_id=$1 and experience_id <> all($2::int[])",
			[latest.id, linked.ids],
		);
	}
	await c.query(
		"delete from experience e where e.person_id=$1 and not exists(select from profile_experience p where p.experience_id=e.id)",
		[personId],
	);
	return { needsDerive };
}

async function linkExperiences(
	c: PoolClient,
	personId: string,
	profileId: string,
	work: ReturnType<typeof periods>,
) {
	const ids: number[] = [];
	let needsDerive = false;
	for (const e of work) {
		const segment = await c.query<{
			id: number;
			extract_content_hash: string | null;
		}>(
			`insert into experience(person_id,kind,experience_type,company,title,description,start_date,end_date,months)
			values($1,'external',$2,$3,$4,$5,$6,$7,$8) on conflict(content_key) do update set months=greatest(experience.months,excluded.months) returning id,extract_content_hash`,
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
		ids.push(row.id);
		await c.query(
			"insert into profile_experience(profile_id,person_id,experience_id) values($1,$2,$3) on conflict do nothing",
			[profileId, personId, row.id],
		);
		if (row.extract_content_hash !== null) continue;
		needsDerive = true;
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
			 where e.id=$1`,
			[row.id],
		);
	}
	return { ids, needsDerive };
}

/** 既无任何资料来源也不在职的人员整体删除，联系、跟进与清单成员随之级联清理。 */
export async function removeOrphanPerson(c: PoolClient, personId: string) {
	const gone = await c.query(
		`delete from person p where p.person_id=$1 and not exists(select from profile_source s where s.person_id=p.person_id)
		 and not exists(select from employment e where e.person_id=p.person_id)`,
		[personId],
	);
	return (gone.rowCount ?? 0) > 0;
}
