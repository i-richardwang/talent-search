import "@tanstack/react-start/server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { reshapingPhrases } from "#/capabilities/corpus/phrases";
import { phrasesOf } from "#/capabilities/corpus/route-texts";
import { educationRank } from "#/kernel/education";
import { educationSegmentsOf, periods, type Resume } from "#/kernel/resume";
import type { ProfileRange } from "#/kernel/visibility";
import { experienceContentKey } from "#/platform/db/content-key";
import { contactKeys } from "#/platform/db/identity-keys";

// 人事资料的可见范围也是「指定组织」，按范围找外部资料时必须排除。
const IN_RANGE =
	"person_id=$1 and source_kind<>'hris' and visibility=$2 and org_path is not distinct from $3";
const rangeArgs = (personId: string, range: ProfileRange) => [
	personId,
	range.visibility,
	range.orgPath,
];
const WANTED_EDUCATION = `jsonb_to_recordset($2::jsonb) w(school text,major text,"educationLevel" text,"educationRank" int,
	"schoolTier" text,"overseasEducated" boolean,"startDate" date,"endDate" date,"graduationYear" int)`;
const SAME_EDUCATION = `(ed.school,ed.major,ed.education_level,ed.education_rank,ed.school_tier,ed.overseas_educated,ed.start_date,ed.end_date,ed.graduation_year)
	is not distinct from (w.school,w.major,w."educationLevel",w."educationRank",w."schoolTier",w."overseasEducated",w."startDate",w."endDate",w."graduationYear")`;

const PROJECTED = [
	"parsed",
	"name",
	"education_level",
	"education_rank",
	"school",
	"major",
	"graduation_year",
	"school_tier",
	"overseas_educated",
	"recruitment",
	"contacts",
] as const;
/** 外部资料上由结构化原文决定的列：原文本身、规整的档案列与联系方式。 */
export const PROJECTED_COLUMNS = PROJECTED.join(",");
export const PROJECTED_EXCLUDED = PROJECTED.map((c) => `excluded.${c}`).join(
	",",
);
export const projectedParams = (first: number) =>
	PROJECTED.map((_, i) => `$${first + i}`).join(",");

/** 按 PROJECTED_COLUMNS 的顺序取值；写资料的地方都经这里投影，档案列与原文不会各说各话。 */
export function projected(r: Resume): unknown[] {
	return [
		r,
		r.name,
		r.education,
		educationRank(r.education),
		r.school,
		r.major?.trim() ?? "",
		r.graduationYear ?? null,
		r.schoolTier?.trim() ?? "",
		r.overseas ?? null,
		r.recruitment?.trim() ?? "",
		r.contacts,
	];
}

/**
 * 认人、建人、给人挂资料或删资料的事务之间排队：同一个人的两份资料并发发布时，
 * 后到的要看得见先到的那份建的人，否则各建一个。只挡这几条发布路径，不挡同步、解析与联系登记。
 */
export async function resolvingPeople(c: Pick<PoolClient, "query">) {
	await c.query(
		"select pg_advisory_xact_lock(hashtextextended('talent_identity:' || current_schema(), 0))",
	);
}

export async function createPerson(c: PoolClient) {
	const id = randomUUID();
	await c.query("insert into person(person_id) values($1)", [id]);
	return id;
}

/** 同一可见范围内采集时间不晚于 capturedAt 的最近一版资料；except 用于改写某一版时跳过它自己。 */
export async function priorInRange(
	c: PoolClient,
	personId: string,
	range: ProfileRange,
	capturedAt: string | Date,
	except: string | null = null,
) {
	const { rows } = await c.query<{ id: string; parsed: Resume }>(
		`select id,parsed from profile_source where ${IN_RANGE} and captured_at <= $4::timestamptz
		 and id is distinct from $5 order by captured_at desc,seq desc limit 1`,
		[...rangeArgs(personId, range), capturedAt, except],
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
 * 让可见范围内最新一版资料生效：检索经历、教育与联系方式身份只挂在生效的那一版上，旧版只留原文供核对。
 * 面试与候选人编号属于带它们进来的那份资料，不随生效切换。
 * 要删除某一版时先带 leaving 调用再删：生效权交给剩余的最新一版，内容没变的经历连同解析结果一起挪过去，不随删除丢掉。
 * needsDerive 表示写入了尚未解析的经历段，调用方据此唤醒经历解析。
 */
export async function activateRange(
	c: PoolClient,
	personId: string,
	range: ProfileRange,
	leaving: string | null = null,
): Promise<{ needsDerive: boolean }> {
	const args = rangeArgs(personId, range);
	const {
		rows: [latest],
	} = await c.query<{
		id: string;
		active: boolean;
		parsed: Resume;
		day: string;
	}>(
		`select id,active,parsed,captured_day::text as day from profile_source where ${IN_RANGE}
		 and id is distinct from $4 order by captured_at desc,seq desc limit 1`,
		[...args, leaving],
	);
	if (!latest) return { needsDerive: false };
	if (!latest.active) {
		// 每个范围只允许一版生效，先撤下旧的再立新的。
		await c.query(
			`update profile_source set active=false where ${IN_RANGE} and active`,
			args,
		);
		await c.query("update profile_source set active=true where id=$1", [
			latest.id,
		]);
	}
	const retired = `select id from profile_source where ${IN_RANGE} and not active`;
	await c.query(
		`delete from person_identity where kind in ('phone','email') and source_id in (${retired})`,
		args,
	);
	await c.query(
		`delete from person_education where source_id in (${retired})`,
		args,
	);
	await syncContactIdentities(c, personId, latest.id, latest.parsed);
	await syncEducations(c, personId, latest.id, latest.parsed);
	return syncExperiences(
		c,
		personId,
		latest.id,
		periods(latest.parsed, latest.day),
		args,
	);
}

async function syncContactIdentities(
	c: PoolClient,
	personId: string,
	sourceId: string,
	r: Resume,
) {
	const keys = contactKeys(r.contacts);
	const wanted = [keys.map((k) => k.kind), keys.map((k) => k.value)];
	await c.query(
		`delete from person_identity i where i.source_id=$1 and i.kind in ('phone','email')
		 and not exists(select from unnest($2::text[],$3::text[]) w(kind,value) where w.kind=i.kind and w.value=i.value)`,
		[sourceId, ...wanted],
	);
	await c.query(
		`insert into person_identity(source_id,person_id,kind,value)
		 select $1,$4,w.kind,w.value from unnest($2::text[],$3::text[]) w(kind,value) on conflict do nothing`,
		[sourceId, ...wanted, personId],
	);
}

async function syncEducations(
	c: PoolClient,
	personId: string,
	sourceId: string,
	r: Resume,
) {
	const educations = JSON.stringify(educationSegmentsOf(r));
	await c.query(
		`delete from person_education ed where ed.source_id=$1 and not exists(
		   select from ${WANTED_EDUCATION} where ${SAME_EDUCATION})`,
		[sourceId, educations],
	);
	await c.query(
		`insert into person_education(source_id,person_id,school,major,education_level,education_rank,school_tier,overseas_educated,start_date,end_date,graduation_year)
		 select $1,$3,w.school,w.major,w."educationLevel",w."educationRank",w."schoolTier",w."overseasEducated",w."startDate",w."endDate",w."graduationYear"
		 from ${WANTED_EDUCATION}
		 where not exists(select from person_education ed where ed.source_id=$1 and ${SAME_EDUCATION})`,
		[sourceId, educations, personId],
	);
}

async function syncExperiences(
	c: PoolClient,
	personId: string,
	sourceId: string,
	work: ReturnType<typeof periods>,
	range: unknown[],
) {
	const keys = work.map((e) => experienceContentKey({ ...e, personId }));
	// 内容没变的经历从旧版挪到新版，编号与已有的解析结果都留着；其余旧经历随之清掉。
	await c.query(
		`update experience e set source_id=$4 from (
			select distinct on (held.content_key) held.id from experience held
			where held.source_id in (select id from profile_source where ${IN_RANGE} and id<>$4)
				and held.content_key=any($5::text[])
				and not exists(select from experience kept where kept.source_id=$4 and kept.content_key=held.content_key)
			order by held.content_key,held.id) moved
		 where moved.id=e.id`,
		[...range, sourceId, keys],
	);
	await c.query(
		`delete from experience e where e.source_id in (select id from profile_source where ${IN_RANGE})
		 and (e.source_id<>$4 or e.content_key<>all($5::text[]))`,
		[...range, sourceId, keys],
	);
	let needsDerive = false;
	await reshapingPhrases(c);
	for (const e of work) {
		const segment = await c.query<{ id: number; added: boolean }>(
			`insert into experience(source_id,person_id,kind,experience_type,company,title,description,start_date,end_date,months)
			values($1,$2,'external',$3,$4,$5,$6,$7,$8,$9)
			on conflict(source_id,content_key) do update set months=greatest(experience.months,excluded.months)
			returning id,(xmax = 0) as added`,
			[
				sourceId,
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
		if (!row.added) continue;
		// 新写入的经历先按原文建索引，立刻搜得到；能力词与推断序列等解析任务按结论补上。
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
	}
	return { needsDerive };
}

/** 既无任何资料也不在职的人员整体删除，联系、跟进与清单成员随之级联清理。 */
export async function removeOrphanPerson(c: PoolClient, personId: string) {
	const gone = await c.query(
		`delete from person p where p.person_id=$1 and not p.is_employee
		 and not exists(select from profile_source s where s.person_id=p.person_id)`,
		[personId],
	);
	return (gone.rowCount ?? 0) > 0;
}
