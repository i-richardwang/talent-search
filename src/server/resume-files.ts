import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { corpusTransaction } from "#/corpus/session";
import { pool } from "#/db";
import { CAN_OPERATE_POOL } from "#/db/pool-access";
import { type DbExecutor, withReadSnapshot } from "#/db/snapshot";
import type { Resume } from "#/ingestion/resume";
import { files } from "#/storage/files";
import { recordPeople } from "./audit";

// 所有创建和清理共用写者锁。失败时元数据留存，下次继续清理。
export async function collectFiles() {
	await corpusTransaction(async (c) => {
		const { rows } = await c.query<{
			id: string;
			sha256: string;
		}>(`select id,sha256 from resume_file f where not exists(select from profile_source s where s.resume_file_id=f.id)
			and not exists(select from resume_import t where t.file_id=f.id) order by f.created_at,f.id limit 256`);
		for (const f of rows) {
			await files.delete(f.sha256);
			await c.query("delete from resume_file where id=$1", [f.id]);
		}
	});
}

export type ResumeSource = {
	id: string;
	source_kind: "pdf_resume" | "recruiting_batch";
	has_file: boolean;
	filename: string;
	uploader: string;
	pool_id: string;
	pool: string;
	day: string;
	contacts: Resume["contacts"];
	periods: {
		company: string;
		title: string;
		start: string;
		end: string;
	}[];
	can_remove: boolean;
	latest: boolean;
};

export async function sourcesFor(store: DbExecutor, personId: string) {
	const { rows } = await store.execute<ResumeSource>(sql`with versions as (
  select s.*,row_number() over(partition by s.pool_id order by s.captured_at desc,s.seq desc) as version_rank
  from profile_source s where s.person_id=${personId} and s.source_kind in ('pdf_resume', 'recruiting_batch')
), viewer as (select u.id, u.role = 'admin' as admin, ${sql.raw(CAN_OPERATE_POOL)} as operate from auth_user u where u.id = current_setting('talent.scope', true) and u.banned is not true)
select s.id,s.source_kind,s.resume_file_id is not null as has_file,
  coalesce(nullif(s.filename, ''), case when s.source_kind = 'recruiting_batch' then '批量导入档案' else '' end) as filename,
  coalesce(u.name,'') as uploader,s.pool_id,p.name as pool,
  to_char(s.captured_at,'YYYY-MM-DD') as day,m.contacts,s.version_rank=1 as latest,
  (select coalesce(jsonb_agg(jsonb_build_object('company',e->>'company','title',e->>'title',
    'start',e->>'start','end',e->>'end')),'[]') from jsonb_array_elements(coalesce(s.parsed->'experiences', '[]'::jsonb)) e) as periods,
  viewer.operate and (m.added_by=viewer.id or coalesce(viewer.admin,false)) as can_remove
from versions s join talent_pool p on p.id=s.pool_id join pool_member m using(pool_id,person_id)
left join auth_user u on u.id=s.created_by cross join viewer
order by s.captured_at desc,s.seq desc`);
	return rows;
}

type Original = { sha256: string; size_bytes: number; filename: string };
export async function pendingResumeResponse(user: string, task: string) {
	const record = await withReadSnapshot(
		{ account: user },
		async (c) =>
			(
				await c.query<Original>(
					`select f.sha256,f.size_bytes,t.filename from resume_import t join resume_file f on f.id=t.file_id
		where t.id=$1 and t.status in ('review','failed')`,
					[task],
				)
			).rows[0],
	);
	return record
		? pdfResponse(record, false)
		: new Response(null, { status: 404 });
}
export async function resumeResponse(
	user: string,
	source: string,
	download: boolean,
) {
	const record = await withReadSnapshot(
		{ account: user },
		async (c) =>
			(
				await c.query<Original & { person_id: string }>(
					`select f.sha256,f.size_bytes,s.person_id,s.filename from profile_source s join resume_file f on s.resume_file_id=f.id where s.id=$1`,
					[source],
				)
			).rows[0],
	);
	if (!record) return new Response(null, { status: 404 });
	const response = await pdfResponse(record, download);
	await recordPeople(pool, {
		action: download ? "resume-download" : "resume-preview",
		userId: user,
		personIds: [record.person_id],
	});
	return response;
}
async function pdfResponse(record: Original, download: boolean) {
	const bytes = await files.get(record.sha256);
	if (bytes.byteLength !== record.size_bytes)
		throw new Error("原件长度与登记值不符");
	return new Response(new Uint8Array(bytes), {
		headers: {
			"Content-Type": "application/pdf",
			"Content-Length": String(bytes.byteLength),
			"Cache-Control": "private, no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "sandbox",
			"Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(record.filename).replace(/'/g, "%27")}`,
		},
	});
}
