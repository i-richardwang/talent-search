import "@tanstack/react-start/server-only";
import { ne, sql } from "drizzle-orm";
import { deploymentAssembly } from "#/capabilities/admin/assembly";
import { UI_ORIGIN } from "#/kernel/audit";
import type { Assembly } from "#/kernel/modules";
import { pageAt, RUNS_PAGE, tablePage } from "#/kernel/paging";
import { RUN_INTERRUPTED } from "#/kernel/run";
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
import { recordTaskEvent } from "#/platform/audit/audit";
import { db, pool } from "#/platform/db";
import {
	appendRunEvent,
	finishRun,
	holdRun,
	RunConflict,
	type RunRow,
	startRun,
} from "#/platform/db/run";
import { deriveSchedule } from "#/platform/db/schema";
import {
	type Scope,
	withCorpusSnapshot,
	withReadSnapshot,
} from "#/platform/db/snapshot";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import { shutdownSignal } from "#/platform/runtime/shutdown";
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

/** 同类任务正在跑、又必须排在它后面跑时，隔这么久再看一次。 */
const LANE_WAIT_MS = 1_000;

type TaskWork = (
	report: Report,
	input: {
		source: SourceConfig | null;
		rejudge: Rejudge | null;
		refresh?: DeriveRefresh;
		part: SyncPart;
		runId: number;
		solve: CorpusSolver;
		/** 有人取消或服务要退出时中止；没做完就停手的要抛出中止原因。 */
		signal: AbortSignal;
	},
) => Promise<void>;

const WORK: Record<TaskKind, TaskWork> = {
	sync: (report, { source, part, signal }) => {
		if (!source) throw new Error("同步任务缺少数据源配置");
		return sync(source, report, part, signal);
	},
	derive: async (report, { runId, refresh, solve, signal }) => {
		await derive(report, {
			signal,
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
	review: async (report, { rejudge, solve, signal }) => {
		const judge = reviewJudge();
		if (judge === "off") return;
		await review(report, {
			budgetMs: REVIEW_BUDGET_MS,
			judge,
			rejudge,
			solve,
			signal,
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
/** 租约过期的运行（进程没了）与已经记为中断的，读出来都是 interrupted；读取不改库。 */
const interrupted = sql`((x.status = 'running' and x.lease_until < now())
	or (x.status = 'failed' and x.error = ${RUN_INTERRUPTED}))`;
const runColumns = sql`${runContext}, r.id,
	case when ${interrupted} then null else x.error end as error,
	case when ${interrupted} then 'interrupted' else x.status end as outcome,
	extract(epoch from now() - r.started_at)::int as "ageSeconds",
	extract(epoch from (x.finished_at - r.started_at))::int as seconds`;
const runRequester = sql`join run x on x.id = r.run_id
	left join audit_event a on a.id = r.request_event_id
	left join auth_user u on u.id = a.user_id`;

async function readTaskHeads(
	store: Pick<typeof db, "execute">,
): Promise<TaskHead[]> {
	const { rows } = await store.execute<TaskHead>(sql`
		with heads as (
			select distinct on (t.kind) t.id,
				count(*) over (partition by t.kind)::int as total
			from task_run t join run x on x.id = t.run_id
			order by t.kind, t.started_at desc, t.id desc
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
			await recordTaskEvent(tx, {
				userId,
				action: enabled ? "enable-derive-schedule" : "disable-derive-schedule",
				origin: UI_ORIGIN,
			});
	});
}

export async function tasksState(
	want: TaskPages = {},
	scope: Scope = "all",
): Promise<TasksState> {
	const [progress, automatic] = await Promise.all([
		deriveProgress(),
		automaticDeriveEnabled(),
	]);
	return withCorpusSnapshot(scope, async (store) => {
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
			join run x on x.id = r.run_id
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

export async function taskLog(runId: number, scope: Scope = "all") {
	const { rows } = await withCorpusSnapshot(scope, (store) =>
		store.execute<TaskLog>(sql`
			select ${runContext}, array(
				select e.payload #>> '{}' from run_event e
				where e.run_id = r.run_id and e.type = 'log' order by e.seq) as log
			from task_run r ${runRequester} where r.id = ${runId}`),
	);
	return rows[0] ?? null;
}

export async function deriveProgress(): Promise<DeriveProgress> {
	return withReadSnapshot("all", progress);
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

/** failure 说明这次为什么没做完；做完了为 null。 */
type TaskResult = { runId: number; failure: string | null };

const STOPPED = "任务没做完就被中止了";

type Registered = { taskId: number; run: RunRow };

/**
 * 同一类任务同时只跑一个：运行表按任务类别只容一次在跑，多个实例并发发起时由它裁决。
 * 上一次没收尾的（租约过期）在这里改记为中断。同类正在跑时返回 "busy"，这一轮不需要跑时返回 null。
 */
async function registerRun(
	kind: TaskKind,
	source: string,
	origin: TaskOrigin,
	refresh?: DeriveRefresh,
): Promise<Registered | "busy" | null> {
	try {
		return await withTransaction(async (client) => {
			if (
				kind === "derive" &&
				origin.trigger !== "cli" &&
				!refresh &&
				!(await queuedDeriveNeeded(client, origin.trigger))
			)
				return null;
			const run = await startRun({ kind, subjectId: kind }, client);
			const { rows } = await client.query<{ id: number }>(
				`insert into task_run (kind, run_id, source, trigger, request_event_id, processed)
				 values ($1, $2, $3, $4, $5, case when $1='derive' then 0 end) returning id`,
				[kind, run.id, source, origin.trigger, origin.requestEventId],
			);
			const row = rows[0];
			if (!row) throw new Error("没能写入这次任务的记录");
			return { taskId: row.id, run };
		});
	} catch (error) {
		if (error instanceof RunConflict) return "busy";
		throw error;
	}
}

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
}

type RunTask = <K extends TaskKind>(
	kind: K,
	options: TaskOrigin & {
		/** 同类任务正在跑时排队等它结束；不等则直接返回 null。 */
		wait?: boolean;
		signal?: AbortSignal;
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
		const source = kind === "sync" ? sourceConfig() : null;
		const stop = shutdownSignal();
		const waitSignal = options.signal
			? AbortSignal.any([options.signal, stop])
			: stop;
		if (waitSignal.aborted) return null;
		let registered = await registerRun(
			kind,
			source?.name ?? "",
			options,
			options.refresh,
		);
		while (registered === "busy" && options.wait) {
			if (waitSignal.aborted) return null;
			await waitFor(LANE_WAIT_MS, waitSignal);
			if (waitSignal.aborted) return null;
			registered = await registerRun(
				kind,
				source?.name ?? "",
				options,
				options.refresh,
			);
		}
		if (registered === null || registered === "busy") return null;
		const { taskId } = registered;
		// 续租、日志落库都在运行上：进程没了租约到期，读的时候就是已中断。
		const run = holdRun(registered.run, { flushMs: FLUSH_MS });
		const say: Report = (line) => {
			options.echo?.(line);
			appendRunEvent(run.id, "log", line);
		};

		let failure: string | null = null;
		let stopped = false;
		try {
			await WORK[kind](say, {
				rejudge: options.rejudge ?? null,
				refresh: options.refresh,
				part: options.part ?? "all",
				runId: taskId,
				source,
				solve,
				signal: run.signal,
			});
		} catch (error) {
			stopped = run.signal.aborted;
			const chain = stopped ? [STOPPED] : causeChain(error);
			failure = chain[0] ?? String(error);
			for (const [depth, line] of chain.entries())
				say(depth === 0 ? `✖ ${line}` : `  ${"  ".repeat(depth)}↳ ${line}`);
		}
		const finished = await finishRun(
			run.id,
			stopped
				? { status: "stopped" }
				: failure
					? { status: "failed", error: failure }
					: { status: "done" },
		);
		if (!finished) {
			console.error(`任务 ${taskId} 的记录没能收尾`);
			failure ??= "任务记录没能收尾";
		}
		return { runId: taskId, failure };
	};
