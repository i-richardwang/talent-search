import "@tanstack/react-start/server-only";
import { ne, sql } from "drizzle-orm";
import { deploymentAssembly } from "#/capabilities/admin/assembly";
import type { Assembly } from "#/kernel/modules";
import { pageAt, RUNS_PAGE, tablePage } from "#/kernel/paging";
import type { TaskLane, TaskLog, TaskPages, TaskRunView } from "#/kernel/task";
import {
	type DeriveProgress,
	type Judge,
	type Rejudge,
	TASK_KINDS,
	type TaskKind,
	type TaskOrigin,
	type TaskTrigger,
} from "#/kernel/task";
import { db, pool } from "#/platform/db";
import { auditEvent, deriveSchedule } from "#/platform/db/schema";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import type { SyncPart } from "./contract";
import { type DeriveRefresh, derive, progress } from "./derive";
import type { Report } from "./report";
import { review } from "./review";
import { reviewApiOpen, reviewJudge } from "./review-judge";
import { type SourceConfig, sourceConfig } from "./sources";
import { sync } from "./sync";
import type { CorpusSolver } from "./work-queue";

const FLUSH_MS = 400;

/** 展开 error.cause 链的最大深度，防止循环引用。 */
const CAUSE_DEPTH = 5;

/** 单轮解析最长运行时长；到时间后收尾，剩下的留给下一轮。 */
const DERIVE_BUDGET_MS = 10 * 60_000;
/** 单轮词表整理最长运行时长；判过的词分批生效，到时间停下不丢已判的结果。 */
const REVIEW_BUDGET_MS = 60 * 60_000;

const HEARTBEAT_MS = 10_000;
/** 心跳停了这么久的运行视为已中断：进程崩溃或被杀时来不及写结束状态。 */
const STALE_SECONDS = 60;

type TaskWork = (
	report: Report,
	input: {
		source: SourceConfig | null;
		rejudge: Rejudge | null;
		refresh?: DeriveRefresh;
		part: SyncPart;
		runId: number;
		solve: CorpusSolver;
	},
) => Promise<void>;

const WORK: Record<TaskKind, TaskWork> = {
	sync: (report, { source, part }) => {
		if (!source) throw new Error("同步任务缺少数据源配置");
		return sync(source, report, part);
	},
	derive: async (report, { runId, refresh, solve }) => {
		await derive(report, {
			budgetMs: DERIVE_BUDGET_MS,
			solve,
			recordBatch: async (client, segments) => {
				await client.query(
					"update task_run set processed=processed+$2 where id=$1",
					[runId, segments],
				);
			},
			refresh,
		});
	},
	review: async (report, { rejudge, solve }) => {
		const judge = reviewJudge();
		if (judge === "off") return;
		await review(report, {
			budgetMs: REVIEW_BUDGET_MS,
			judge,
			rejudge,
			solve,
		});
		if (judge === "external" && !reviewApiOpen())
			report("  外部整理接口未启用，请配置独立于 DERIVE_TOKEN 的 REVIEW_TOKEN");
	},
};

type TasksState = {
	assembly: Assembly;
	lanes: TaskLane[];
	running: boolean;
	judge: Judge;
};

type StoredRun = TaskRunView;

type TaskHead = StoredRun & { total: number };

const runContext = sql`r.kind, r.source, r.trigger, r.processed, u.name as "requestedBy",
	to_char(r.started_at, 'YYYY-MM-DD HH24:MI') as "startedAt"`;
const runColumns = sql`${runContext}, r.id, r.error,
	case when r.status = 'running' and (r.heartbeat_at is null
		or r.heartbeat_at < now() - make_interval(secs => ${STALE_SECONDS}))
		then 'interrupted' else r.status end as outcome,
	extract(epoch from now() - r.started_at)::int as "ageSeconds",
	extract(epoch from (r.finished_at - r.started_at))::int as seconds`;
const runRequester = sql`left join audit_event a on a.id = r.request_event_id
	left join auth_user u on u.id = a.user_id`;

async function readTaskHeads(
	store: Pick<typeof db, "execute">,
): Promise<TaskHead[]> {
	const { rows } = await store.execute<TaskHead>(sql`
		with heads as (
			select distinct on (kind) id,
				count(*) over (partition by kind)::int as total
			from task_run order by kind, started_at desc, id desc
		)
		select ${runColumns}, h.total
		from task_run r join heads h on h.id = r.id
		${runRequester}`);
	return rows;
}

async function automaticDeriveEnabled(
	client: Queryable = pool,
): Promise<boolean> {
	const { rows } = await client.query<{ enabled: boolean }>(
		"select enabled from derive_schedule where kind='derive'",
	);
	return rows[0]?.enabled ?? process.env.DERIVE_SCHEDULE_ENABLED !== "false";
}

export async function setAutomaticDerive(
	userId: string,
	enabled: boolean,
): Promise<void> {
	await db.transaction(async (tx) => {
		const changed = await tx
			.insert(deriveSchedule)
			.values({ kind: "derive", enabled })
			.onConflictDoUpdate({
				target: deriveSchedule.kind,
				set: { enabled },
				setWhere: ne(deriveSchedule.enabled, enabled),
			})
			.returning({ kind: deriveSchedule.kind });
		if (changed.length)
			await tx.insert(auditEvent).values({
				userId,
				action: enabled ? "enable-derive-schedule" : "disable-derive-schedule",
			});
	});
}

export async function tasksState(want: TaskPages = {}): Promise<TasksState> {
	const [progress, automatic] = await Promise.all([
		deriveProgress(),
		automaticDeriveEnabled(),
	]);
	return db.transaction(async (store) => {
		const heads = await readTaskHeads(store);
		// 显式投影字段，避免将 log 等额外列透传给前端
		const seen = (row: StoredRun): TaskRunView => ({
			error: row.error,
			id: row.id,
			processed: row.processed,
			trigger: row.trigger,
			requestedBy: row.requestedBy,
			kind: row.kind,
			outcome: row.outcome,
			seconds: row.seconds,
			source: row.source,
			startedAt: row.startedAt,
			ageSeconds: row.ageSeconds,
		});
		const lanes = TASK_KINDS.map((kind) => {
			const head = heads.find((row) => row.kind === kind);
			const total = head?.total ?? 0;
			return {
				at: pageAt(total, want[kind], RUNS_PAGE),
				kind,
				latest: head ? seen(head) : null,
				total,
			};
		});
		const { rows } = await store.execute<StoredRun>(sql`
		select ${runColumns}
		from (
			select r.*, row_number() over (partition by r.kind order by r.started_at desc, r.id desc) as n
			from task_run r
			join unnest(
				${sql.param(heads.map((h) => h.kind))}::text[],
				${sql.param(heads.map((h) => h.id))}::int[]
			) head(kind, id) on head.kind = r.kind and r.id <= head.id
		) r
		join unnest(
			${sql.param(lanes.map((lane) => lane.kind))}::text[],
			${sql.param(lanes.map((lane) => lane.at.offset))}::int[],
			${sql.param(lanes.map((lane) => lane.at.limit))}::int[]
		) as want(kind, skip, take) on want.kind = r.kind
		${runRequester}
		where r.n > want.skip and r.n <= want.skip + want.take
		order by r.started_at desc, r.id desc`);

		return {
			assembly: deploymentAssembly(),
			judge: reviewJudge(),
			lanes: lanes.map(({ at, kind, latest, total }) => ({
				kind,
				latest,
				runs: tablePage(
					rows.filter((row) => row.kind === kind).map(seen),
					total,
					at,
				),
				...(kind === "derive" && { derivation: { progress, automatic } }),
			})),
			running: heads.some((head) => head.outcome === "running"),
		};
	});
}

export async function taskLog(runId: number) {
	const { rows } = await db.execute<TaskLog>(sql`
		select ${runContext}, r.log from task_run r
		${runRequester} where r.id = ${runId}`);
	return rows[0] ?? null;
}

export async function deriveProgress(): Promise<DeriveProgress> {
	return withReadSnapshot("all", progress);
}

/** 日志只追加新行，一轮几千行也不反复重写整份；落库串行，失败的行留到下一次一起写。 */
function logger(runId: number) {
	const log: string[] = [];
	let sent = 0;
	let writing: Promise<void> = Promise.resolve();
	let timer: ReturnType<typeof setTimeout> | null = null;

	const flush = (): Promise<void> => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		writing = writing
			.then(async () => {
				const lines = log.slice(sent);
				if (lines.length === 0) return;
				await pool.query(
					"update task_run set log = log || $2::text[] where id = $1",
					[runId, lines],
				);
				sent += lines.length;
			})
			.catch((error) => {
				console.error(`任务 ${runId} 的日志进度没能写入：`, error);
			});
		return writing;
	};

	const report: Report = (line) => {
		log.push(line);
		if (!timer) timer = setTimeout(flush, FLUSH_MS);
	};

	return {
		report,
		/** 等在途的落库结束，交回还没写进去的行，由收尾语句连同结束状态一起写。 */
		finish: async () => {
			if (timer) clearTimeout(timer);
			timer = null;
			await writing;
			return log.slice(sent);
		},
	};
}

function causeChain(error: unknown): string[] {
	const lines: string[] = [];
	let current = error;
	while (
		current !== null &&
		current !== undefined &&
		lines.length < CAUSE_DEPTH
	) {
		lines.push(current instanceof Error ? current.message : String(current));
		current = current instanceof Error ? current.cause : undefined;
	}
	return lines.length ? lines : [String(error)];
}

/** 自动解析的开关只管排班和导入触发的运行；管理员手动发起、外部交回结果后的运行不受它限制。 */
async function queuedDeriveNeeded(
	client: Queryable,
	trigger: Exclude<TaskTrigger, "cli">,
) {
	if (trigger === "schedule" || trigger === "import") {
		// 共享表锁使管理员的切换与本轮运行记录的发布串行。
		await client.query("lock table derive_schedule in share mode");
		if (!(await automaticDeriveEnabled(client))) return false;
	}
	const { done, total } = await progress(client);
	return done !== total;
}

type TaskResult = { runId: number; failure: string | null };

const LANE =
	"hashtextextended('talent_task:' || current_schema() || ':' || $1, 0)";

/**
 * 同一类任务同时只跑一个：在独占连接上取这一类的会话级锁，不同类之间互不阻塞。
 * 收尾失败的连接直接销毁，不带着锁回池。
 */
async function enterLane(kind: TaskKind, wait: boolean) {
	const client = await pool.connect();
	try {
		if (wait) await client.query(`select pg_advisory_lock(${LANE})`, [kind]);
		else {
			const { rows } = await client.query<{ entered: boolean }>(
				`select pg_try_advisory_lock(${LANE}) as entered`,
				[kind],
			);
			if (!rows[0]?.entered) {
				client.release();
				return null;
			}
		}
	} catch (error) {
		client.release(true);
		throw error;
	}
	return {
		client,
		leave: async () => {
			try {
				await client.query(`select pg_advisory_unlock(${LANE})`, [kind]);
				client.release();
			} catch {
				client.release(true);
			}
		},
	};
}

/** 须持有这一类的锁：此时库里同类还标着运行中的记录只可能是上次没收尾的，改记为已中断。 */
function registerRun(
	kind: TaskKind,
	source: string,
	origin: TaskOrigin,
): Promise<number | null> {
	return withTransaction(async (client) => {
		if (
			kind === "derive" &&
			origin.trigger !== "cli" &&
			!(await queuedDeriveNeeded(client, origin.trigger))
		)
			return null;
		await client.query(
			"update task_run set status='interrupted' where kind=$1 and status='running'",
			[kind],
		);
		const { rows } = await client.query<{ id: number }>(
			`insert into task_run (kind, source, trigger, request_event_id, processed, log, status, heartbeat_at)
			 values ($1, $2, $3, $4, case when $1='derive' then 0 end, '{}'::text[], 'running', now()) returning id`,
			[kind, source, origin.trigger, origin.requestEventId],
		);
		const row = rows[0];
		if (!row) throw new Error("没能写入这次任务的记录");
		return row.id;
	});
}

export type RunTask = <K extends TaskKind>(
	kind: K,
	options: TaskOrigin & {
		/** 同类任务正在跑时排队等它结束；不等则直接返回 null。 */
		wait?: boolean;
		part?: K extends "sync" ? SyncPart : never;
		echo?: Report;
		rejudge?: K extends "review" ? Rejudge | null : never;
		refresh?: K extends "derive" ? DeriveRefresh : never;
	},
) => Promise<TaskResult | null>;

/** 解析与词表整理的内置处理器由智能体层传入，本层不调模型。 */
export const taskRunner =
	(solve: CorpusSolver): RunTask =>
	async (kind, options) => {
		const lane = await enterLane(kind, options.wait ?? false);
		if (!lane) return null;
		let beat: ReturnType<typeof setInterval> | undefined;
		try {
			const source = kind === "sync" ? sourceConfig() : null;
			const runId = await registerRun(kind, source?.name ?? "", options);
			if (runId === null) return null;
			// 心跳走持锁的那条连接：顺带让它保持活跃，连接断了心跳也随之停下。
			beat = setInterval(() => {
				lane.client
					.query("update task_run set heartbeat_at=now() where id=$1", [runId])
					.catch((error) =>
						console.error(`任务 ${runId} 的心跳没能写入：`, error),
					);
			}, HEARTBEAT_MS);

			const { report, finish } = logger(runId);
			const say: Report = (line) => {
				options.echo?.(line);
				report(line);
			};

			let failure: string | null = null;
			try {
				try {
					await WORK[kind](say, {
						rejudge: options.rejudge ?? null,
						refresh: options.refresh,
						part: options.part ?? "all",
						runId,
						source,
						solve,
					});
				} catch (error) {
					const chain = causeChain(error);
					failure = chain[0] ?? String(error);
					for (const [depth, line] of chain.entries())
						say(depth === 0 ? `✖ ${line}` : `  ${"  ".repeat(depth)}↳ ${line}`);
				}
				await pool.query(
					`update task_run set finished_at=now(), status=$2, error=$3, log = log || $4::text[]
					 where id=$1`,
					[runId, failure ? "failed" : "done", failure, await finish()],
				);
			} catch (error) {
				console.error(`任务 ${runId} 的记录没能收尾：`, error);
				failure ??= causeChain(error)[0] ?? String(error);
			}
			return { runId, failure };
		} finally {
			clearInterval(beat);
			await lane.leave();
		}
	};
