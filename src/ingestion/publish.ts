import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { prunePhrases } from "#/corpus/phrases";
import { asReader, authorizedPool } from "#/db/snapshot";
import { exactPersonId, matches } from "#/identity/match";
import { recordPeople } from "#/server/audit";
import { appendTouch } from "#/server/person-touches";
import type { Decision } from "./decision";
import {
	createProfilePerson,
	isCurrentProfile,
	publishContacts,
	replaceEducations,
	replaceExperiences,
} from "./profile";
import {
	educationRowsOf,
	periods,
	REVIEW_REASON,
	type Resume,
	resumeSchema,
	sanitized,
} from "./resume";
import type { Touch } from "./touch";

export type ImportRow = {
	id: string;
	owner_id: string;
	pool_id: string;
	file_id: string;
	day: string;
	draft: Resume | null;
	touch: Touch | null;
};

async function saveProfile(
	c: PoolClient,
	t: ImportRow,
	r: Resume,
	id: string,
	work: ReturnType<typeof periods>,
	educations: ReturnType<typeof educationRowsOf>,
) {
	const created = await c.query<{ id: string }>(
		`insert into profile_source(person_id,source_kind,pool_id,resume_file_id,filename,created_by,captured_at,parsed,recruitment)
		select $1,'pdf_resume',pool_id,file_id,filename,owner_id,created_at,$3,$4 from resume_import where id=$2 returning id`,
		[id, t.id, r, r.recruitment?.trim() ?? ""],
	);
	const profile = created.rows[0]?.id;
	if (!profile) throw new Error("未创建资料");
	if (!(await isCurrentProfile(c, id, t.pool_id, profile))) return;
	await publishContacts(c, id, t.pool_id, t.owner_id, r.contacts);
	await replaceEducations(c, id, t.pool_id, educations);
	await replaceExperiences(c, id, t.pool_id, profile, work);
	await prunePhrases(c);
}
function candidates(c: PoolClient, t: ImportRow, r: Resume) {
	return asReader(c, t.owner_id, () => matches(c, r, t.day, t.file_id));
}

export async function classifyImport(c: PoolClient, t: ImportRow, raw: Resume) {
	const r = sanitized(resumeSchema.parse(raw));
	await authorizedPool(c, t.owner_id, t.pool_id);
	const alternatives = await candidates(c, t, r);
	const exact = await exactPersonId(c, alternatives, r, t.day, t.owner_id);
	if (exact) return publish(c, t, r, exact, "duplicate");
	const missing = r.experiences.some(
		(e) => !e.start || !e.end || (!e.title && !e.company),
	);
	if (
		alternatives.length ||
		missing ||
		r.reviewReason ||
		!r.experiences.length
	) {
		await c.query(
			"update resume_import set status='review',draft=$2,message=$3 where id=$1",
			[
				t.id,
				r,
				r.reviewReason ||
					(missing || !r.experiences.length
						? REVIEW_REASON.dates
						: REVIEW_REASON.identity),
			],
		);
		return false;
	}
	return publish(c, t, r, null, "added");
}

export async function adjudicateImport(
	c: PoolClient,
	t: ImportRow,
	choice: Decision,
) {
	await authorizedPool(c, t.owner_id, t.pool_id);
	if (choice.action === "cancel") {
		await c.query(
			"update resume_import set status='cancelled',file_id=null,draft=null,touch=null,message='' where id=$1",
			[t.id],
		);
		return false;
	}
	const r = sanitized(resumeSchema.parse(choice.draft ?? t.draft));
	const task = {
		...t,
		touch: choice.touch === undefined ? t.touch : choice.touch,
	};
	if (choice.action === "new") return publish(c, task, r, null, "added");
	if (!(await candidates(c, t, r)).some((m) => m.personId === choice.personId))
		throw new Error("找不到可关联的档案，请重新核对");
	return publish(c, task, r, choice.personId, "added");
}

async function publish(
	c: PoolClient,
	t: ImportRow,
	r: Resume,
	existing: string | null,
	status: "added" | "duplicate",
) {
	const work = periods(r, t.day);
	const educations = educationRowsOf(r);
	const id = existing ?? (await createProfilePerson(c, r));
	const original = await c.query(
		"select 1 from profile_source where person_id=$1 and pool_id=$2 and resume_file_id=$3",
		[id, t.pool_id, t.file_id],
	);
	if (!original.rowCount) {
		await saveProfile(c, t, r, id, work, educations);
		await recordPeople(c, {
			action: existing ? "talent-link" : "talent-add",
			userId: t.owner_id,
			personIds: [id],
		});
	}
	if (t.touch) await appendTouch(c, t.owner_id, id, t.touch);
	await c.query(
		"update resume_import set status=$2,draft=null,touch=null,file_id=null,person_id=$3,message='' where id=$1",
		[t.id, status, id],
	);
	return !original.rowCount;
}
