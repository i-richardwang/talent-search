import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { prunePhrases } from "#/capabilities/corpus/phrases";
import { appendTouch } from "#/capabilities/pool/person-touches";
import {
	assertPublishable,
	REVIEW_REASON,
	type Resume,
	resumeSchema,
	sanitized,
} from "#/kernel/resume";
import type { Decision } from "#/kernel/resume-import";
import type { Touch } from "#/kernel/touch";
import {
	type ProfileRange,
	type ProfileVisibility,
	profileRangeOf,
} from "#/kernel/visibility";
import { recordPeople } from "#/platform/audit/audit";
import { asReader, authorizedRange } from "#/platform/db/snapshot";
import { exactPersonId, matches } from "./match";
import {
	activateRange,
	createProfilePerson,
	isLatestInRange,
	mergeContacts,
	priorInRange,
} from "./profile";

export type ImportRow = {
	id: string;
	owner_id: string;
	visibility: ProfileVisibility;
	org_path: string | null;
	file_id: string;
	created_at: Date;
	day: string;
	draft: Resume | null;
	touch: Touch | null;
};

export const importRange = (t: Pick<ImportRow, "visibility" | "org_path">) =>
	profileRangeOf(t.visibility, t.org_path);

async function saveProfile(
	c: PoolClient,
	t: ImportRow,
	r: Resume,
	personId: string,
	range: ProfileRange,
) {
	const prior = await priorInRange(c, personId, range, t.created_at);
	const parsed = {
		...r,
		contacts: mergeContacts(r.contacts, prior?.parsed.contacts),
	};
	const created = await c.query<{ id: string }>(
		`insert into profile_source(person_id,source_kind,visibility,org_path,resume_file_id,filename,created_by,captured_at,parsed,recruitment)
		select $1,'pdf_resume',$3,$4,file_id,filename,owner_id,created_at,$5,$6 from resume_import where id=$2 returning id`,
		[
			personId,
			t.id,
			range.visibility,
			range.orgPath,
			parsed,
			r.recruitment?.trim() ?? "",
		],
	);
	const profile = created.rows[0]?.id;
	if (!profile) throw new Error("未创建资料");
	if (!(await isLatestInRange(c, personId, range, profile))) return;
	await activateRange(c, personId, range);
	await prunePhrases(c);
}
function candidates(c: PoolClient, t: ImportRow, r: Resume) {
	return asReader(c, t.owner_id, () => matches(c, r, t.day, t.file_id));
}

export async function classifyImport(c: PoolClient, t: ImportRow, raw: Resume) {
	const r = sanitized(resumeSchema.parse(raw));
	await authorizedRange(c, t.owner_id, importRange(t));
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
	if (choice.action === "cancel") {
		await authorizedRange(c, t.owner_id, importRange(t));
		await c.query(
			"update resume_import set status='cancelled',file_id=null,draft=null,touch=null,message='' where id=$1",
			[t.id],
		);
		return false;
	}
	const range = choice.range ?? importRange(t);
	await authorizedRange(c, t.owner_id, range);
	const r = sanitized(resumeSchema.parse(choice.draft ?? t.draft));
	const task = {
		...t,
		visibility: range.visibility,
		org_path: range.orgPath,
		touch: choice.touch === undefined ? t.touch : choice.touch,
	};
	await c.query(
		"update resume_import set visibility=$2,org_path=$3 where id=$1",
		[t.id, range.visibility, range.orgPath],
	);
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
	assertPublishable(r, t.day);
	const range = importRange(t);
	const id = existing ?? (await createProfilePerson(c, r));
	const original = await c.query(
		"select 1 from profile_source where person_id=$1 and visibility=$2 and org_path is not distinct from $3 and resume_file_id=$4",
		[id, range.visibility, range.orgPath, t.file_id],
	);
	if (!original.rowCount) {
		await saveProfile(c, t, r, id, range);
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
