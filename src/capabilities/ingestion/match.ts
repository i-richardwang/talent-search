import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import type { Resume } from "#/kernel/resume";
import { periods } from "#/kernel/resume";
import type { IdentityCandidate } from "#/kernel/resume-import";
import { experienceContentKey } from "#/platform/db/content-key";
import { contactKeys } from "#/platform/db/identity-keys";
import { asReader } from "#/platform/db/snapshot";

type Match = IdentityCandidate & { sameFile: boolean; sameIdentity: boolean };
// 所有输入行均由当前账号的读者角色读取。文件哈希只在可见资料内参与判断。
// target 是上传时指定归属的人，只要对当前账号可见就列为候选。
export async function matches(
	client: PoolClient,
	draft: Resume,
	asOf: string,
	fileId: string,
	target: string | null = null,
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
		jobs: IdentityCandidate["jobs"];
		contacts: Resume["contacts"][];
	}>(
		`select c.person_id as id,c.name,c.school,c.education_level as education,
		exists(select from profile_source s where s.person_id=c.person_id and s.resume_file_id=$2) as same_file,
		exists(select from person_identity i where i.person_id=c.person_id and (i.kind||':'||i.value)=any($3::text[])) as strong,
		array(select i.kind||':'||i.value from person_identity i join profile_source s on s.id=i.source_id
			where i.person_id=c.person_id and s.source_kind='hris' and i.kind in ('phone','email') order by i.kind) as hr_contacts,
		coalesce((select jsonb_agg(s.contacts) from profile_source s
			where s.person_id=c.person_id and s.source_kind<>'hris' and s.active),'[]') as contacts,
		coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'company',e.company,'title',e.title,
			'start',e.start_date,'end',e.end_date) order by e.start_date desc,e.id) from (
				select distinct on (content_key) * from experience
				where person_id=c.person_id and not unemployed order by content_key,id) e),'[]') as jobs
		from person_card c where c.person_id in (select h.person_id from person_card h where h.name=$1
			union select s.person_id from profile_source s where s.resume_file_id=$2
			union select i.person_id from person_identity i where (i.kind||':'||i.value)=any($3::text[])
			union select v.person_id from visible_source v where v.person_id=$4)`,
		[draft.name, fileId, identityKeys, target],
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
			r.id === target ||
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
	const work = periods(r, day);
	const proposed = compare.map((m) => ({
		person_id: m.personId,
		keys: [
			...new Set(
				work.map((e) => experienceContentKey({ ...e, personId: m.personId })),
			),
		].sort(),
	}));
	const visible = await asReader(c, user, () =>
		c.query<{ person_id: string; keys: string[] }>(
			`select person_id,array_agg(distinct content_key) as keys from experience
			where person_id=any($1::text[]) and not unemployed group by person_id`,
			[compare.map((m) => m.personId)],
		),
	);
	const keysByPerson = new Map(visible.rows.map((p) => [p.person_id, p.keys]));
	const same = proposed.filter((p) => {
		const keys = keysByPerson.get(p.person_id)?.toSorted();
		return (
			keys?.length === p.keys.length &&
			keys.every((key, i) => key === p.keys[i])
		);
	});
	return same.length === 1 ? same[0]?.person_id : undefined;
}
