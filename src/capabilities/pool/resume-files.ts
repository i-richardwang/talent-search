import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import { UI_ORIGIN } from "#/kernel/audit";
import type { ResumeSource } from "#/kernel/resume";
import { recordView } from "#/platform/audit/audit";
import { pool } from "#/platform/db";
import { CAN_OPERATE_POOL, isAdminSql } from "#/platform/db/access";
import { type DbExecutor, withReadSnapshot } from "#/platform/db/snapshot";
import { withTransaction } from "#/platform/db/transaction";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import { files } from "#/platform/storage/files";

/** 上传先登记文件、再写原件、最后建导入任务；刚登记的文件在这段时间里还没人引用，不能当垃圾收。 */
const UPLOAD_GRACE = "10 minutes";

/**
 * 清理没人引用的原件，连同按文件内容缓存的解析结果一起删。
 * 先删库行再删磁盘文件且均在提交前完成：
 * 1) 任何 SQL 异常都在触碰磁盘前回滚，不留指向缺失原件的损坏记录；
 * 2) 未提交的 DELETE 持有 sha256 唯一索引元组锁，并发上传同一份文件会在 ON CONFLICT(sha256)
 *    排队等到物理删除完成并提交后才执行 files.put，避免删掉刚重新上传的原件。
 */
export async function collectFiles() {
	await withTransaction(async (c) => {
		const { rows } = await c.query<{
			id: string;
			sha256: string;
		}>(`select id,sha256 from resume_file f where f.created_at < now() - interval '${UPLOAD_GRACE}'
			and not exists(select from profile_source s where s.resume_file_id=f.id)
			and not exists(select from resume_import t where t.file_id=f.id)
			order by f.created_at,f.id limit 256 for update of f skip locked`);
		if (!rows.length) return;
		const ids = rows.map((f) => f.id);
		const shas = rows.map((f) => f.sha256);
		await c.query(
			"delete from conclusion where kind='resume_parse' and input_key=any($1::text[])",
			[shas],
		);
		await c.query("delete from resume_file where id=any($1::text[])", [ids]);
		for (const sha of shas) {
			await files.delete(sha).catch((error) => {
				console.error("清理孤立原件文件失败", {
					sha,
					reason: error instanceof Error ? error.message : String(error),
				});
			});
		}
	});
}

/** 当前账号可见的外部资料，按采集时间从新到旧；每个可见范围内生效的那一版标为 latest。 */
export async function sourcesFor(store: DbExecutor, personId: string) {
	const { rows } =
		await store.execute<ResumeSource>(sql`with viewer as (select u.id, ${sql.raw(isAdminSql("u"))} as admin, ${sql.raw(CAN_OPERATE_POOL)} as operate from auth_user u where u.id = current_setting('talent.scope', true) and u.banned is not true)
select s.id,s.source_kind,s.resume_file_id is not null as has_file,
  coalesce(nullif(s.filename, ''), case when s.source_kind = 'recruiting_batch' then '批量导入档案' else '' end) as filename,
  s.visibility,s.org_path,
  s.captured_day::text as day,s.contacts,s.active as latest,
  (select coalesce(jsonb_agg(jsonb_build_object('company',e->>'company','title',e->>'title',
    'start',e->>'start','end',e->>'end')),'[]') from jsonb_array_elements(coalesce(s.parsed->'experiences', '[]'::jsonb)) e) as periods,
  coalesce(viewer.operate and (s.created_by=viewer.id or viewer.admin), false) as can_remove
from profile_source s left join viewer on true
where s.person_id=${personId} and s.source_kind<>'hris'
order by s.captured_at desc,s.seq desc`);
	return rows;
}

type Original = { sha256: string; size_bytes: number; filename: string };

/** 原件只在页面上打开；同一天重复预览或下载同一份只记一条，写不进审计就不给原件。 */
export async function pendingResumeResponse(user: string, task: string) {
	assertModuleEnabled("pool");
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
	if (!record) return new Response(null, { status: 404 });
	await recordView(pool, {
		userId: user,
		action: "resume-preview",
		resource: { type: "pending-resume", id: task },
		personIds: [],
		origin: UI_ORIGIN,
	});
	return pdfResponse(record, false);
}
export async function resumeResponse(
	user: string,
	source: string,
	download: boolean,
) {
	assertModuleEnabled("pool");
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
	await recordView(pool, {
		userId: user,
		action: download ? "resume-download" : "resume-preview",
		resource: { type: "resume-file", id: source },
		personIds: [record.person_id],
		origin: UI_ORIGIN,
	});
	return pdfResponse(record, download);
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
