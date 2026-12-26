import "@tanstack/react-start/server-only";
import { APICallError } from "ai";
import type { PoolClient } from "pg";
import { pruneOrphanPhrases } from "#/capabilities/corpus/phrases";
import { matches } from "#/capabilities/ingestion/match";
import { openResumePdf } from "#/capabilities/ingestion/pdf";
import { UI_ORIGIN } from "#/kernel/audit";
import { DomainError } from "#/kernel/errors";
import {
	educationSegmentsOf,
	periods,
	type Resume,
	resumeSchema,
	sanitized,
} from "#/kernel/resume";
import type { Decision } from "#/kernel/resume-import";
import type { Touch } from "#/kernel/touch";
import type { ProfileRange } from "#/kernel/visibility";
import { profileConfigured, profileModel } from "#/platform/ai/router";
import { recordView } from "#/platform/audit/audit";
import { pool } from "#/platform/db";
import { readConclusions, saveConclusions } from "#/platform/db/conclusion";
import { identityLock, phraseSharedLock } from "#/platform/db/locks";
import {
	expireStale,
	type Finish,
	finishRun,
	type HeldRun,
	holdRun,
	RunConflict,
	startRun,
} from "#/platform/db/run";
import {
	asReader,
	authorizedRange,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { withTransaction } from "#/platform/db/transaction";
import { wakeIngestionJob } from "#/platform/jobs/queue";
import { assertModuleEnabled } from "#/platform/runtime/deployment";
import { digest, files } from "#/platform/storage/files";
import {
	adjudicateImport,
	classifyImport,
	type ImportRow,
	importRange,
} from "./publish";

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
		throw new DomainError("请选择 20 MB 以内的 PDF 文件");
	const sha = digest(bytes);
	// 先登记内容键，再写原件。进程中断后没有引用的元数据仍能引导清理。
	// 重新登记同一份文件时刷新登记时间：清理任务据此知道它正被上传，不会在建好导入任务前把原件收走。
	const fileId = await withTransaction(async (c) => {
		await authorizedRange(c, user, range);
		const file = await c.query<{ id: string }>(
			"insert into resume_file(sha256,size_bytes) values($1,$2) on conflict(sha256) do update set created_at=now() returning id",
			[sha, bytes.length],
		);
		const id = file.rows[0]?.id;
		if (!id) throw new Error("未登记文件");
		return id;
	});
	await files.put(sha, bytes);
	const id = await withTransaction(async (c) => {
		await authorizedRange(c, user, range);
		if (targetPersonId) {
			const seen = await asReader(c, user, () =>
				c.query("select 1 from visible_source where person_id=$1 limit 1", [
					targetPersonId,
				]),
			);
			if (!seen.rowCount) throw new DomainError("找不到这个人的档案");
		}
		const task = await c.query<{ id: string }>(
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
		const id = task.rows[0]?.id;
		if (!id) throw new Error("未创建导入任务");
		return id;
	});
	await wakeIngestionJob("resume-import");
	return id;
}

/** 离线视觉解析：读 PDF 交回结构化简历，由智能体层传入，本层不调模型。 */
export type ResumeParser = {
	/** 解析函数的版本：提示词或模型一变，旧的解析结果不再复用。 */
	version: () => string;
	parse: (
		pdf: Awaited<ReturnType<typeof openResumePdf>>,
		asOf: string,
		signal: AbortSignal,
	) => Promise<Resume>;
};

/** 缓存的解析结果按这次上传的日期重新清洗、校验；过不了就当没有缓存，重新解析。 */
function reusableDraft(output: unknown, asOf: string): Resume | null {
	const parsed = resumeSchema.safeParse(output);
	if (!parsed.success) return null;
	const clean = sanitized(parsed.data);
	try {
		periods(clean, asOf, "draft");
		educationSegmentsOf(clean);
	} catch {
		return null;
	}
	return clean;
}

/**
 * 同一份文件（按内容）在同一版解析函数下只读一次模型：结果按文件内容存进结论表，
 * 换个范围或换个人再传同一份文件时直接取用。归属、可见范围与发布仍按每次上传各自判断。
 */
async function parsedResume(
	parser: ResumeParser,
	sha256: string,
	asOf: string,
	read: () => Promise<Resume>,
): Promise<Resume> {
	const version = parser.version();
	const cached = (
		await readConclusions(pool, "resume_parse", version, [sha256])
	).get(sha256);
	const reused = cached && !cached.failed && reusableDraft(cached.output, asOf);
	if (reused) return reused;
	const draft = await read();
	await saveConclusions(
		pool,
		"resume_parse",
		version,
		[{ inputKey: sha256, output: draft }],
		profileModel("resume"),
	);
	return draft;
}

const IMPORT = "resume_import";

type Claimed = ImportRow & { sha256: string };

function rawClient(
	tx: Parameters<NonNullable<Finish["within"]>>[0],
): PoolClient {
	const client = (tx as unknown as { session?: { client?: PoolClient } })
		.session?.client;
	if (!client || typeof client.query !== "function")
		throw new Error("事务连接不可用");
	return client;
}

/**
 * 领下一份待读的简历并登记它的运行：处理期间靠续租占着这一份，不占数据库连接。
 * 处理到一半进程没了的，租约到期后下一轮接着读；别的实例正在读的那一份跳过。
 */
async function claimNext(): Promise<{ task: Claimed; run: HeldRun } | null> {
	try {
		const claimed = await withTransaction(async (c) => {
			// 先将租约过期的运行改记中断，再锁 resume_import，与 finishRun 的加锁次序（run → resume_import）一致。
			const { rows: stale } = await c.query<{ subject_id: string }>(
				`select subject_id from run where kind='${IMPORT}' and status='running' and lease_until < now()
				 order by created_at,id limit 64`,
			);
			for (const { subject_id } of stale)
				await expireStale(c, IMPORT, subject_id);
			const { rows } = await c.query<Claimed>(
				`with next as (
					update resume_import set status='processing' where id=(
						select t.id from resume_import t where t.status in ('queued','processing')
						and t.file_id is not null
						and not exists(select from run r where r.kind='${IMPORT}' and r.subject_id=t.id
							and r.status='running')
						order by t.created_at,t.id limit 1 for update skip locked) returning *)
				select t.*,f.sha256,${capturedDay} from next t join resume_file f on f.id=t.file_id`,
			);
			const task = rows[0];
			if (!task) return null;
			const run = await startRun(
				{ kind: IMPORT, subjectId: task.id, ownerId: task.owner_id },
				c,
			);
			return { task, run };
		});
		return claimed && { task: claimed.task, run: holdRun(claimed.run) };
	} catch (error) {
		// 两个实例同时领到同一份：让给先登记的那个。
		if (error instanceof RunConflict) return null;
		throw error;
	}
}

/** 领一份待读的简历处理完；读到一半被中止时为 stopped，这一份原样留着，下一轮接着读。 */
export async function processNextResume(parser: ResumeParser) {
	const claimed = await claimNext();
	if (!claimed) return "idle" as const;
	const { task, run } = claimed;
	let settled = false;
	try {
		const outcome = await processClaimed(task, parser, run);
		settled = true;
		return outcome;
	} finally {
		if (!settled)
			await finishRun(run.id, { status: "failed", error: "处理失败" });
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
async function processClaimed(
	task: Claimed,
	parser: ResumeParser,
	run: HeldRun,
): Promise<"published" | "processed" | "stopped"> {
	let stage: ImportStage = "资料权限";
	let draft: Resume | null = null;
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
				if (!row) throw new DomainError("资料权限已变更");
				return row;
			},
		);
		draft = input.draft;
		if (!draft && !input.source) {
			stage = "离线模型";
			draft = await parsedResume(parser, task.sha256, task.day, async () => {
				stage = "原件读取";
				const original = await files.get(task.sha256);
				stage = "PDF 解析";
				const pdf = await openResumePdf(original);
				try {
					stage = "离线模型";
					return await parser.parse(pdf, task.day, run.signal);
				} finally {
					await pdf.close();
				}
			});
		}
		run.signal.throwIfAborted();
		stage = "资料发布";
		let published = false;
		const finished = await finishRun(run.id, {
			status: "done",
			within: async (tx) => {
				const c = rawClient(tx);
				await identityLock(c);
				await phraseSharedLock(c);
				const {
					rows: [locked],
				} = await c.query<ImportRow>(
					`select t.*,${capturedDay} from resume_import t where t.id=$1 and t.status='processing' for update`,
					[task.id],
				);
				if (!locked) return undefined;
				// 资料版本可能在排队等发布时撤权或删除，复用其内容前须在发布事务内读取。
				const current =
					draft ??
					(await asReader(
						c,
						locked.owner_id,
						async () =>
							(
								await c.query<{ parsed: Resume }>(
									"select parsed from profile_source where id=$1",
									[input.source],
								)
							).rows[0]?.parsed,
					));
				if (!current) {
					await authorizedRange(c, locked.owner_id, importRange(locked));
					await c.query(
						"update resume_import set status='queued' where id=$1",
						[locked.id],
					);
					published = false;
					return undefined;
				}
				published = await classifyImport(c, locked, current);
				return undefined;
			},
		});
		if (finished && published) await pruneOrphanPhrases();
		return finished && published ? "published" : "processed";
	} catch (error) {
		if (run.signal.aborted) {
			await finishRun(run.id, { status: "stopped" });
			return "stopped";
		}
		// PDF 与端点异常都可能含原件内容，仅记录步骤、系统任务编号和受控原因。
		const reason = failureReason(stage, error);
		console.error("简历导入失败", { task: task.id, stage, reason });
		await finishRun(run.id, {
			status: "failed",
			error: `${stage}：${reason}`,
			within: async (tx) => {
				const c = rawClient(tx);
				const { rowCount } = await c.query(
					"select 1 from resume_import where id=$1 and status='processing' for update",
					[task.id],
				);
				if (!rowCount) return undefined;
				await c.query(
					"update resume_import set status='failed',message=$2,draft=coalesce($3,draft) where id=$1",
					[task.id, "没读出来，请对照原件填写", draft],
				);
				return undefined;
			},
		});
		return "processed";
	}
}

export async function decideImport(
	user: string,
	id: string,
	choice: Decision | "retry",
) {
	assertModuleEnabled("pool");
	const added = await withTransaction(async (c) => {
		await identityLock(c);
		await phraseSharedLock(c);
		const { rows } = await c.query<ImportRow>(
			`select t.*,${capturedDay} from resume_import t where t.id=$1 and t.owner_id=$2 and t.status in ('failed','review') for update`,
			[id, user],
		);
		const task = rows[0];
		if (!task) throw new DomainError("找不到待处理的简历");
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
	if (added) {
		await wakeIngestionJob("derive");
		await pruneOrphanPhrases();
	}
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
		if (!t) throw new DomainError("找不到待核对的简历");
		const candidates = t.draft
			? await matches(c, t.draft, t.day, t.file_id, t.target_person_id)
			: [];
		const queueResult = await c.query<{ id: string; filename: string }>(
			"select id,filename from resume_import where status in ('review','failed') order by created_at desc,id",
		);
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
	// 还没读出内容的一份没有可看的资料：现在就记，会占掉当天重读出来以后该留的那一条。
	if (review.draft)
		await recordView(pool, {
			action: "view",
			userId: user,
			resource: { type: "pending-resume", id },
			personIds: review.candidates.map((c) => c.personId),
			origin: UI_ORIGIN,
		});
	return review;
}
