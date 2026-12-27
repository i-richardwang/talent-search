import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { exactPersonId, matches } from "#/capabilities/ingestion/match";
import {
	activateRange,
	createPerson,
	isLatestInRange,
	mergeContacts,
	PROJECTED_COLUMNS,
	priorInRange,
	projected,
	projectedParams,
} from "#/capabilities/ingestion/profile";
import { UI_ORIGIN } from "#/kernel/audit";
import { DomainError } from "#/kernel/errors";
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
import { COMMAND_LABEL } from "#/kernel/workspace-ops";
import { recordPeople, recordWorkspaceOp } from "#/platform/audit/audit";
import { asReader, authorizedRange } from "#/platform/db/snapshot";
import { appendTouch } from "./person-touches";

export type ImportRow = {
	id: string;
	owner_id: string;
	visibility: ProfileVisibility;
	org_path: string | null;
	file_id: string;
	target_person_id: string | null;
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
		`insert into profile_source(person_id,source_kind,visibility,org_path,active,resume_file_id,filename,created_by,
			captured_at,captured_day,${PROJECTED_COLUMNS})
		select $1,'pdf_resume',$3,$4,false,file_id,filename,owner_id,created_at,(created_at at time zone 'UTC')::date,
			${projectedParams(5)} from resume_import where id=$2 returning id`,
		[personId, t.id, range.visibility, range.orgPath, ...projected(parsed)],
	);
	const profile = created.rows[0]?.id;
	if (!profile) throw new Error("未创建资料");
	if (!(await isLatestInRange(c, personId, range, profile))) return;
	await activateRange(c, personId, range);
}

/** 核对时改过的内容写回已入库的同一份原件，不另起一版。 */
async function reviseProfile(
	c: PoolClient,
	profile: { id: string; captured_at: Date },
	r: Resume,
	personId: string,
	range: ProfileRange,
) {
	const prior = await priorInRange(
		c,
		personId,
		range,
		profile.captured_at,
		profile.id,
	);
	const parsed = {
		...r,
		contacts: mergeContacts(r.contacts, prior?.parsed.contacts),
	};
	await c.query(
		`update profile_source set (${PROJECTED_COLUMNS})=(${projectedParams(2)}) where id=$1`,
		[profile.id, ...projected(parsed)],
	);
	await activateRange(c, personId, range);
}

function candidates(c: PoolClient, t: ImportRow, r: Resume) {
	return asReader(c, t.owner_id, () =>
		matches(c, r, t.day, t.file_id, t.target_person_id),
	);
}

async function visibleToOwner(c: PoolClient, t: ImportRow, personId: string) {
	const seen = await asReader(c, t.owner_id, () =>
		c.query("select 1 from visible_source where person_id=$1 limit 1", [
			personId,
		]),
	);
	return Boolean(seen.rowCount);
}

export async function classifyImport(c: PoolClient, t: ImportRow, raw: Resume) {
	const r = sanitized(resumeSchema.parse(raw));
	await authorizedRange(c, t.owner_id, importRange(t));
	const alternatives = await candidates(c, t, r);
	const exact = await exactPersonId(c, alternatives, r, t.day, t.owner_id);
	if (exact) return publish(c, t, r, exact, "duplicate");
	const target = alternatives.find((m) => m.personId === t.target_person_id);
	const missing = r.experiences.some(
		(e) => !e.start || !e.end || (!e.title && !e.company),
	);
	const incomplete = missing || r.reviewReason || !r.experiences.length;
	// 上传时已指定归属的人，内容完整就直接并入，不再比对身份。
	if (target && !incomplete) return publish(c, t, r, target.personId, "added");
	if (alternatives.length || incomplete) {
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
	// 核对时改过姓名或经历也照样能并入：只要求这个人对操作者可见，不要求草稿仍能匹配上。
	if (!(await visibleToOwner(c, t, choice.personId)))
		throw new DomainError("找不到可关联的档案，请重新核对");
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
	const id = existing ?? (await createPerson(c));
	const {
		rows: [original],
	} = await c.query<{ id: string; captured_at: Date }>(
		`select id,captured_at from profile_source where person_id=$1 and source_kind='pdf_resume'
		 and visibility=$2 and org_path is not distinct from $3 and resume_file_id=$4`,
		[id, range.visibility, range.orgPath, t.file_id],
	);
	// 自动判定为重复时原件已在库，沿用库里核对过的内容；人工核对后并入则以这次核对的内容为准。
	const changed = !original || status === "added";
	if (!original) await saveProfile(c, t, r, id, range);
	else if (changed) await reviseProfile(c, original, r, id, range);
	if (changed)
		await recordPeople(c, {
			action: existing ? "talent-link" : "talent-add",
			userId: t.owner_id,
			personIds: [id],
			origin: UI_ORIGIN,
		});
	if (t.touch && (await appendTouch(c, t.owner_id, id, t.touch)))
		await recordWorkspaceOp(c, {
			userId: t.owner_id,
			text: `${COMMAND_LABEL.record_touch} 1 人`,
			personIds: [id],
			origin: UI_ORIGIN,
		});
	await c.query(
		"update resume_import set status=$2,draft=null,touch=null,file_id=null,person_id=$3,message='' where id=$1",
		[t.id, status, id],
	);
	return changed;
}
