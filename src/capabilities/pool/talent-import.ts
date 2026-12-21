import "@tanstack/react-start/server-only";
import { APICallError } from "ai";
import type { PoolClient } from "pg";
import { matches } from "#/capabilities/ingestion/match";
import { openResumePdf } from "#/capabilities/ingestion/pdf";
import {
	adjudicateImport,
	classifyImport,
	type ImportRow,
	importRange,
} from "#/capabilities/ingestion/publish";
import type { Resume } from "#/kernel/resume";
import type { Decision } from "#/kernel/resume-import";
import type { Touch } from "#/kernel/touch";
import type { ProfileRange } from "#/kernel/visibility";
import { profileConfigured } from "#/platform/ai/router";
import { recordPeople } from "#/platform/audit/audit";
import { pool } from "#/platform/db";
import {
	corpusTransaction,
	inTransaction,
	withCorpusWrite,
} from "#/platform/db/corpus-session";
import {
	asReader,
	authorizedRange,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { wakeIngestionJob } from "#/platform/jobs/queue";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import { digest, files } from "#/platform/storage/files";

const capturedDay =
	"to_char(t.created_at at time zone 'UTC','YYYY-MM-DD') as day";

/** targetPersonId 是从某人档案页上传新版简历时指定的归属，须对上传者可见。 */
export async function uploadResume(
	user: string,
	range: ProfileRange,
	name: string,
	bytes: Uint8Array,
	touch: Touch | null = null,
	targetPersonId: string | null = null,
) {
	assertModuleEnabled("pool");
	if (
		!bytes.length ||
		bytes.length > 20 * 1024 * 1024 ||
		new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-"
	)
		throw new Error("请选择 20 MB 以内的 PDF 文件");
	const id = await withCorpusWrite(async (c) => {
		const sha = digest(bytes);
		// 先登记内容键，再写原件。进程中断后没有引用的元数据仍能引导清理。
		const fileId = await inTransaction(c, async () => {
			await authorizedRange(c, user, range);
			const file = await c.query<{ id: string }>(
				"insert into resume_file(sha256,size_bytes) values($1,$2) on conflict(sha256) do update set sha256=excluded.sha256 returning id",
				[sha, bytes.length],
			);
			const id = file.rows[0]?.id;
			if (!id) throw new Error("未登记文件");
			return id;
		});
		await files.put(sha, bytes);
		const task = await inTransaction(c, async () => {
			await authorizedRange(c, user, range);
			if (targetPersonId) {
				const seen = await asReader(c, user, () =>
					c.query("select 1 from visible_source where person_id=$1 limit 1", [
						targetPersonId,
					]),
				);
				if (!seen.rowCount) throw new Error("找不到这个人的档案");
			}
			return c.query<{ id: string }>(
				"insert into resume_import(visibility,org_path,owner_id,file_id,filename,touch,target_person_id) values ($1,$2,$3,$4,$5,$6,$7) returning id",
				[
					range.visibility,
					range.orgPath,
					user,
					fileId,
					name.slice(0, 255),
					touch,
					targetPersonId,
				],
			);
		});
		const id = task.rows[0]?.id;
		if (!id) throw new Error("未创建导入任务");
		return id;
	});
	await wakeIngestionJob("resume-import");
	return id;
}

/** 离线视觉解析：读 PDF 交回结构化简历，由智能体层传入，本层不调模型。 */
export type ResumeParser = (
	pdf: Awaited<ReturnType<typeof openResumePdf>>,
	asOf: string,
) => Promise<Resume>;

export async function processNextResume(parse: ResumeParser) {
	const worker = await pool.connect();
	let discard = true;
	try {
		const lock = await worker.query<{ ok: boolean }>(
			"select pg_try_advisory_lock(hashtextextended(current_schema()||':resume-import',0)) as ok",
		);
		if (!lock.rows[0]?.ok) {
			discard = false;
			return "idle" as const;
		}
		try {
			return await processClaimed(worker, parse);
		} finally {
			await worker.query(
				"select pg_advisory_unlock(hashtextextended(current_schema()||':resume-import',0))",
			);
			discard = false;
		}
	} finally {
		worker.release(discard);
	}
}
type ImportStage =
	| "资料权限"
	| "原件读取"
	| "PDF 解析"
	| "离线模型"
	| "资料发布";
function failureReason(stage: ImportStage, error: unknown) {
	if (stage !== "离线模型") return "处理失败";
	if (!profileConfigured("resume")) return "端点未配置";
	for (let e = error; e instanceof Error; e = e.cause) {
		if (e.name === "TimeoutError" || e.name === "AbortError")
			return "请求超时或中止";
		if (APICallError.isInstance(e) && Number.isInteger(e.statusCode))
			return `HTTP ${e.statusCode}`;
	}
	return "连接失败或未提交有效结果";
}
async function processClaimed(worker: PoolClient, parse: ResumeParser) {
	const { rows } = await worker.query<
		ImportRow & { sha256: string }
	>(`with next as (
		update resume_import set status='processing' where id=(select id from resume_import where status in ('queued','processing') order by created_at,id limit 1) returning *)
		select t.*,f.sha256,${capturedDay} from next t join resume_file f on f.id=t.file_id`);
	const task = rows[0];
	if (!task) return "idle" as const;
	let stage: ImportStage = "资料权限";
	try {
		const input = await withReadSnapshot(
			{ account: task.owner_id },
			async (c) => {
				const {
					rows: [row],
				} = await c.query<{ draft: Resume | null; source: string | null }>(
					// 已入库资料的 parsed 含同范围上一版合并来的联系方式和核对修改，只能在同一可见范围内复用。
					`select t.draft,(
                select s.id from profile_source s where s.resume_file_id=t.file_id
                and s.source_kind='pdf_resume' and s.visibility=t.visibility and s.org_path is not distinct from t.org_path
                order by s.captured_at desc,s.seq desc limit 1
            ) as source from resume_import t where t.id=$1 and t.status='processing'`,
					[task.id],
				);
				if (!row) throw new Error("资料权限已变更");
				return row;
			},
		);
		let draft = input.draft;
		if (!draft && !input.source) {
			stage = "原件读取";
			const original = await files.get(task.sha256);
			stage = "PDF 解析";
			const pdf = await openResumePdf(original);
			try {
				stage = "离线模型";
				draft = await parse(pdf, task.day);
			} finally {
				await pdf.close();
			}
			stage = "资料发布";
			await worker.query(
				"update resume_import set draft=$2 where id=$1 and status='processing'",
				[task.id, draft],
			);
		}
		stage = "资料发布";
		const published = await corpusTransaction(async (c) => {
			// 资料版本可能在等待写者锁时撤权或删除，复用其内容前须在发布事务内读取。
			const current =
				draft ??
				(await asReader(
					c,
					task.owner_id,
					async () =>
						(
							await c.query<{ parsed: Resume }>(
								"select parsed from profile_source where id=$1",
								[input.source],
							)
						).rows[0]?.parsed,
				));
			if (!current) {
				await authorizedRange(c, task.owner_id, importRange(task));
				await c.query("update resume_import set status='queued' where id=$1", [
					task.id,
				]);
				return false;
			}
			return classifyImport(c, task, current);
		});
		return published ? "published" : "processed";
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "55P03") {
			await pool.query(
				"update resume_import set status='queued' where id=$1 and status='processing'",
				[task.id],
			);
			return "idle" as const;
		}
		// PDF 与端点异常都可能含原件内容，仅记录步骤、系统任务编号和受控原因。
		console.error("简历导入失败", {
			task: task.id,
			stage,
			reason: failureReason(stage, error),
		});
		await pool.query(
			"update resume_import set status='failed',message=$2 where id=$1 and status='processing'",
			[task.id, "没读出来，请对照原件填写"],
		);
	}
	return "processed" as const;
}

export async function decideImport(
	user: string,
	id: string,
	choice: Decision | "retry",
) {
	assertModuleEnabled("pool");
	const added = await corpusTransaction(async (c) => {
		const { rows } = await c.query<ImportRow>(
			`select t.*,${capturedDay} from resume_import t where t.id=$1 and t.owner_id=$2 and t.status in ('failed','review') for update`,
			[id, user],
		);
		const task = rows[0];
		if (!task) throw new Error("找不到待处理的简历");
		if (choice === "retry") {
			await authorizedRange(c, user, importRange(task));
			await c.query(
				"update resume_import set status='queued',draft=null,message='' where id=$1",
				[id],
			);
			return;
		}
		return adjudicateImport(c, task, choice);
	});
	if (added) await wakeIngestionJob("derive");
	if (choice === "retry" || choice.action === "cancel")
		await wakeIngestionJob("resume-import");
	return added;
}

export async function reviewImport(user: string, id: string) {
	assertModuleEnabled("pool");
	const review = await withReadSnapshot({ account: user }, async (c) => {
		const { rows } = await c.query<
			ImportRow & {
				filename: string;
				message: string;
			}
		>(
			`select t.*,${capturedDay} from resume_import t
 where t.id=$1 and t.status in ('review','failed')`,
			[id],
		);
		const t = rows[0];
		if (!t) throw new Error("找不到待核对的简历");
		const [candidates, queueResult] = await Promise.all([
			t.draft
				? matches(c, t.draft, t.day, t.file_id, t.target_person_id)
				: Promise.resolve([]),
			c.query<{ id: string; filename: string }>(
				"select id,filename from resume_import where status in ('review','failed') order by created_at desc,id",
			),
		]);
		return {
			id: t.id,
			filename: t.filename,
			message: t.message,
			range: importRange(t),
			capturedOn: t.day,
			draft: t.draft,
			touch: t.touch,
			queue: queueResult.rows,
			candidates: candidates.map(
				({ personId, name, school, education, jobs }) => ({
					personId,
					name,
					school,
					education,
					jobs,
				}),
			),
		};
	});
	await recordPeople(pool, {
		action: "view",
		userId: user,
		personIds: review.candidates.map((c) => c.personId),
	});
	return review;
}
