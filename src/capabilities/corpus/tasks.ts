import "@tanstack/react-start/server-only";
import { eq, ne, sql } from "drizzle-orm";
import {
	type Assembly,
	deploymentAssembly,
} from "#/capabilities/admin/assembly";
import { pageAt, RUNS_PAGE, type TablePage, tablePage } from "#/kernel/paging";
import {
	type Rejudge,
	TASK_KINDS,
	type TaskKind,
	type TaskOrigin,
	type TaskTrigger,
} from "#/kernel/task";
import { db, pool } from "#/platform/db";
import {
	acquireCorpusSession,
	type CorpusClient,
	type CorpusSession,
	corpusSessionOwners,
} from "#/platform/db/corpus-session";
import { auditEvent, deriveSchedule, taskRun } from "#/platform/db/schema";
import { withReadSnapshot } from "#/platform/db/snapshot";
import type { SyncPart } from "./contract";
import {
	type DeriveProgress,
	type DeriveRefresh,
	derive,
	progress,
} from "./derive";
import type { Judge } from "./judgment";
import type { Report } from "./report";
import { review } from "./review";
import { reviewApiOpen, reviewJudge } from "./review-judge";
import { type SourceConfig, sourceConfig } from "./sources";
import { sync } from "./sync";
import type { CorpusSolver } from "./work-queue";

const FLUSH_MS = 400;

/** 展开 error.cause 链的最大深度，防止循环引用。 */
const CAUSE_DEPTH = 5;

/** 单轮解析最长运行时长；超时主动释放写者锁，避免阻塞排队的同步任务。 */
const DERIVE_BUDGET_MS = 10 * 60_000;

type TaskWork = (
	session: CorpusSession,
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
	sync: (session, report, { source, part }) => {
		if (!source) throw new Error("同步任务缺少数据源配置");
		return sync(session, source, report, part);
	},
	derive: async (session, report, { runId, refresh, solve }) => {
		await derive(session, report, {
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
	review: async (session, report, { rejudge, solve }) => {
		const judge = reviewJudge();
		if (judge === "off") return;
		await review(session, report, { judge, rejudge, solve });
		if (judge === "external" && !reviewApiOpen())
			report("  外部整理接口未启用，请配置独立于 DERIVE_TOKEN 的 REVIEW_TOKEN");
	},
};

export type TaskOutcome = "running" | "interrupted" | "failed" | "done";

/** 时刻与耗时在数据库侧统一计算，避免服务端与客户端时区或时钟差异引发 React 水合不一致。 */
export type TaskRunView = {
	id: number;
	trigger: TaskTrigger | null;
	requestedBy: string | null;
	processed: number | null;
	kind: TaskKind;
	source: string;
	startedAt: string;
	ageSeconds: number;
	seconds: number | null;
	error: string | null;
	outcome: TaskOutcome;
};

export type TaskLane = {
	kind: TaskKind;
	latest: TaskRunView | null;
	runs: TablePage<TaskRunView>;
	derivation?: { progress: DeriveProgress; automatic: boolean };
};

export type TaskPages = Partial<Record<TaskKind, number>>;

type TasksState = {
	assembly: Assembly;
	lanes: TaskLane[];
	running: boolean;
	judge: Judge;
};

type StoredRun = Omit<TaskRunView, "outcome">;

function outcome(run: StoredRun, live: boolean): TaskOutcome {
	if (run.seconds !== null) return run.error ? "failed" : "done";
	return live ? "running" : "interrupted";
}

type TaskHead = StoredRun & { total: number };

const taskSessionName = (runId: number) => `talent-search task ${runId}`;

const runContext = sql`r.kind, r.source, r.trigger, r.processed, u.name as "requestedBy",
	to_char(r.started_at, 'YYYY-MM-DD HH24:MI') as "startedAt"`;
const runColumns = sql`${runContext}, r.id, r.error,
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
		${runRequester}
		for share of r`);
	return rows;
}

async function automaticDeriveEnabled(
	client: CorpusClient = pool,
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
		// 先对最新运行行加 FOR SHARE 锁再查持锁连接，防止收尾事务在观测期间更新状态并释放写者锁
		const heads = await readTaskHeads(store);
		const owners = await corpusSessionOwners(store);
		const active = owners.length > 0;
		// 显式投影字段，避免将 log 等额外列透传给前端
		const seen = (row: StoredRun): TaskRunView => ({
			error: row.error,
			id: row.id,
			processed: row.processed,
			trigger: row.trigger,
			requestedBy: row.requestedBy,
			kind: row.kind,
			outcome: outcome(row, owners.includes(taskSessionName(row.id))),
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
			running: active,
		};
	});
}

export type TaskLog = Pick<
	TaskRunView,
	"kind" | "source" | "startedAt" | "trigger" | "processed" | "requestedBy"
> & { log: string[] };

export async function taskLog(runId: number) {
	const { rows } = await db.execute<TaskLog>(sql`
		select ${runContext}, r.log from task_run r
		${runRequester} where r.id = ${runId}`);
	return rows[0] ?? null;
}

export async function deriveProgress(): Promise<DeriveProgress> {
	return withReadSnapshot("all", progress);
}

/** 串行化日志落库，防止旧快照覆盖新进度；单次失败不影响内存缓冲。 */
function logger(runId: number) {
	const log: string[] = [];
	let writing: Promise<void> = Promise.resolve();
	let timer: ReturnType<typeof setTimeout> | null = null;

	const flush = (): Promise<void> => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		if (log.length === 0) return writing;
		const lines = [...log];
		writing = writing
			.then(async () => {
				await db
					.update(taskRun)
					.set({ log: lines })
					.where(eq(taskRun.id, runId));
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
		finish: async () => {
			await flush();
			return log;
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

/** 持有语料锁时检查。共享表锁使管理员的切换与本轮运行记录的发布串行。 */
async function queuedDeriveNeeded(
	client: CorpusClient,
	trigger: Exclude<TaskTrigger, "cli">,
) {
	if (trigger !== "admin") {
		await client.query("lock table derive_schedule in share mode");
		if (!(await automaticDeriveEnabled(client))) return false;
	}
	const { done, total } = await progress(client);
	return done !== total;
}

type TaskResult = { runId: number; failure: string | null };

async function registerRun(
	client: CorpusClient,
	kind: TaskKind,
	source: string,
	origin: TaskOrigin,
): Promise<number | null> {
	try {
		await client.query("begin");
		if (
			kind === "derive" &&
			origin.trigger !== "cli" &&
			!(await queuedDeriveNeeded(client, origin.trigger))
		) {
			await client.query("commit");
			return null;
		}
		const { rows } = await client.query<{ id: number }>(
			`insert into task_run (kind, source, trigger, request_event_id, processed, log)
			 values ($1, $2, $3, $4, case when $1='derive' then 0 end, '{}'::text[]) returning id`,
			[kind, source, origin.trigger, origin.requestEventId],
		);
		const row = rows[0];
		if (!row) throw new Error("没能写入这次任务的记录");
		const runId = row.id;
		// 提交前先登记 application_name，避免观测方看到已提交运行行却查不到持锁会话而误判为 interrupted
		await client.query("select set_config('application_name', $1, false)", [
			taskSessionName(runId),
		]);
		await client.query("commit");
		return runId;
	} catch (error) {
		await client.query("rollback");
		throw error;
	}
}

export type RunTask = <K extends TaskKind>(
	kind: K,
	options: TaskOrigin & {
		wait?: boolean;
		part?: K extends "sync" ? SyncPart : never;
		echo?: Report;
		rejudge?: K extends "review" ? Rejudge | null : never;
		refresh?: K extends "derive" ? DeriveRefresh : never;
	},
) => Promise<TaskResult | null>;

/** 语料任务在写者锁内执行；解析与词表整理的内置处理器由智能体层传入，本层不调模型。 */
export const taskRunner =
	(solve: CorpusSolver): RunTask =>
	async (kind, options) => {
		const session = await acquireCorpusSession(options.wait ?? false, kind);
		if (!session) return null;
		try {
			const source = kind === "sync" ? sourceConfig() : null;
			const runId = await registerRun(
				session.client,
				kind,
				source?.name ?? "",
				options,
			);
			if (runId === null) return null;

			const { report, finish } = logger(runId);
			const say: Report = (line) => {
				options.echo?.(line);
				report(line);
			};

			let failure: string | null = null;
			try {
				try {
					await WORK[kind](session, say, {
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
				const log = await finish();
				await db
					.update(taskRun)
					.set({ finishedAt: new Date(), error: failure, log })
					.where(eq(taskRun.id, runId));
			} catch (error) {
				console.error(`任务 ${runId} 的记录没能收尾：`, error);
				failure ??= causeChain(error)[0] ?? String(error);
			}
			return { runId, failure };
		} finally {
			await session.release();
		}
	};
