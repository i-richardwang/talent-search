import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import type { Resume } from "#/kernel/resume";
import { periods } from "#/kernel/resume";
import { asReader } from "#/platform/db/snapshot";
import { contactKeys } from "./contacts";

export type IdentityCandidate = {
	personId: string;
	name: string;
	school: string;
	education: string;
	jobs: Job[];
};
type Match = IdentityCandidate & { sameFile: boolean; sameIdentity: boolean };
type Job = {
	id: number;
	company: string;
	title: string;
	start: string;
	end: string | null;
};
// 所有输入行均由当前账号的读者角色读取。文件哈希只在可见资料内参与判断。
export async function matches(
	client: PoolClient,
	draft: Resume,
	asOf: string,
	fileId: string,
): Promise<Match[]> {
	const work = periods(draft, asOf, "draft");
	const hashes = contactKeys(draft.contacts);
	const identityKeys = hashes.map((h) => `${h.kind}:${h.value}`).sort();
	const { rows } = await client.query<{
		id: string;
		name: string;
		school: string;
		education: string;
		same_file: boolean;
		hr_contacts: string[];
		strong: boolean;
		jobs: Job[];
		contacts: Resume["contacts"][];
	}>(
		`select c.person_id as id,c.name,c.school,c.education_level as education,
		exists(select from profile_source s where s.person_id=c.person_id and s.resume_file_id=$2) as same_file,
		exists(select from person_identity i where i.person_id=c.person_id and (i.kind||':'||i.value)=any($3::text[])) as strong,
		array(select i.kind||':'||i.value from person_identity i where i.person_id=c.person_id and i.visibility is null and i.kind in ('phone','email') order by i.kind) as hr_contacts,
		coalesce((select jsonb_agg(latest.parsed->'contacts') from (
			select distinct on (s.visibility,s.org_path) s.parsed from profile_source s where s.person_id=c.person_id and s.visibility is not null
			order by s.visibility,s.org_path,s.captured_at desc,s.seq desc) latest),'[]') as contacts,
		coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'company',e.company,'title',e.title,
			'start',e.start_date,'end',e.end_date) order by e.start_date desc,e.id) from experience e where e.person_id=c.person_id and not e.unemployed),'[]') as jobs
		from person_card c where c.person_id in (select h.person_id from person_card h where h.name=$1
			union select s.person_id from profile_source s where s.resume_file_id=$2
			union select i.person_id from person_identity i where (i.kind||':'||i.value)=any($3::text[]))`,
		[draft.name, fileId, identityKeys],
	);
	const out: Match[] = [];
	for (const r of rows) {
		const sameSchool =
			!!draft.school &&
			!!draft.education &&
			r.school === draft.school &&
			r.education === draft.education;
		const overlaps = work.some((e) =>
			r.jobs.some((j) => {
				if (e.company)
					return (
						e.company === j.company &&
						e.startDate <= (j.end ?? asOf) &&
						j.start <= (e.endDate ?? asOf)
					);
				return (
					!j.company &&
					!!e.title &&
					e.title === j.title &&
					e.startDate === j.start &&
					e.endDate === j.end
				);
			}),
		);
		const contactsMatch =
			r.contacts.some(
				(c) =>
					JSON.stringify(contactKeys(c)) === JSON.stringify(hashes) &&
					c.wechat.trim() === draft.contacts.wechat.trim(),
			) ||
			(!r.contacts.length &&
				!draft.contacts.wechat &&
				JSON.stringify(identityKeys) === JSON.stringify(r.hr_contacts));
		const sameIdentity =
			contactsMatch &&
			r.name === draft.name &&
			r.school === draft.school &&
			r.education === draft.education &&
			work.length > 0 &&
			work.length === draft.experiences.length;
		if (
			r.same_file ||
			r.strong ||
			(r.name === draft.name && (sameSchool || overlaps))
		)
			out.push({
				personId: r.id,
				sameFile: r.same_file,
				name: r.name,
				school: r.school,
				education: r.education,
				sameIdentity,
				jobs: r.jobs,
			});
	}
	return out;
}

export async function exactPersonId(
	c: PoolClient,
	alternatives: Match[],
	r: Resume,
	day: string,
	user: string,
) {
	const identical = alternatives.filter((m) => m.sameFile);
	if (identical.length)
		return identical.length === 1 ? identical[0]?.personId : undefined;
	const compare = alternatives.filter((m) => m.sameIdentity);
	if (!compare.length) return;
	await c.query(
		"create temp table proposed_work(like experience including generated including defaults) on commit drop",
	);
	await c.query("alter table proposed_work drop column id");
	const work = periods(r, day);
	await c.query(
		`insert into proposed_work(person_id,kind,experience_type,company,title,description,start_date,end_date,months)
			select id,'external',w."experienceType",w.company,w.title,w.description,w."startDate",w."endDate",w.months
			from unnest($1::text[]) id cross join jsonb_to_recordset($2) w("experienceType" text,company text,title text,description text,"startDate" date,"endDate" date,months int)`,
		[compare.map((m) => m.personId), JSON.stringify(work)],
	);
	const proposed = await c.query<{ person_id: string; keys: string[] }>(
		"select person_id,array_agg(distinct content_key order by content_key) as keys from proposed_work group by person_id",
	);
	const visible = await asReader(c, user, () =>
		c.query<{ person_id: string; keys: string[] }>(
			`select person_id,array_agg(content_key order by content_key) as keys from experience
			where person_id=any($1::text[]) and not unemployed group by person_id`,
			[compare.map((m) => m.personId)],
		),
	);
	const keysByPerson = new Map(visible.rows.map((p) => [p.person_id, p.keys]));
	const same = proposed.rows.filter((p) => {
		const keys = keysByPerson.get(p.person_id);
		return (
			keys?.length === p.keys.length &&
			keys.every((key, i) => key === p.keys[i])
		);
	});
	return same.length === 1 ? same[0]?.person_id : undefined;
}
