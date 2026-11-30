/**
 * 语料任务的运行记录、日志与状态。
 *
 * 写者由 corpus/session.ts 串行化；运行记录发布前，在拿到锁的那个连接上登记运行身份。
 * 状态读取保护当前记录并确认锁在谁手里，完成记录先于释放锁。
 * 输出批量写入 task_run，任务失败写入 error；日志写入失败只报告到服务端。
 */

import "@tanstack/react-start/server-only";
import { eq, ne, sql } from "drizzle-orm";
import type { SyncPart } from "#/corpus/contract";
import { type DeriveProgress, derive, progress } from "#/corpus/derive";
import type { Judge } from "#/corpus/judgment";
import type { Report } from "#/corpus/report";
import { review } from "#/corpus/review";
import {
	acquireCorpusSession,
	type CorpusClient,
	type CorpusSession,
	corpusSessionOwners,
} from "#/corpus/session";
import { type SourceConfig, sourceConfig } from "#/corpus/sources";
import { sync } from "#/corpus/sync";
import { db, pool } from "#/db";
import { auditEvent, deriveSchedule, taskRun } from "#/db/schema";
import { withReadSnapshot } from "#/db/snapshot";
import { pageAt, RUNS_PAGE, type TablePage, tablePage } from "#/lib/paging";
import {
	type Rejudge,
	TASK_KINDS,
	type TaskKind,
	type TaskOrigin,
	type TaskTrigger,
} from "#/lib/task";
import { configured, reviewJudge } from "./review";

/** 攒多久写一次日志。够短，页面上看着是在动的；够长，上千行不变成上千次往返。 */
const FLUSH_MS = 400;

/** 一行记录里最多展开几层来由。有环的错误链也就到此为止。 */
const CAUSE_DEPTH = 5;

/**
 * 一轮解析最多跑多久。到点就放锁退出，下一轮接着：同步在排队的话能插进来，
 * 一轮的记录也不至于长到没法看。
 */
const DERIVE_BUDGET_MS = 10 * 60_000;

/** 任务：拿着写者连接干活，过程交给 `report`。 */
type TaskWork = (
	session: CorpusSession,
	report: Report,
	input: {
		source: SourceConfig | null;
		rejudge: Rejudge | null;
		part: SyncPart;
		runId: number;
	},
) => Promise<void>;

/** 各自的道理在 `src/corpus/` 下的同名模块里。 */
const WORK: Record<TaskKind, TaskWork> = {
	sync: (session, report, { source, part }) => {
		if (!source) throw new Error("同步任务缺少数据源配置");
		return sync(session, source, report, part);
	},
	derive: async (session, report, { runId }) => {
		await derive(
			session,
			report,
			DERIVE_BUDGET_MS,
			async (client, segments) => {
				await client.query(
					"update task_run set processed=processed+$2 where id=$1",
					[runId, segments],
				);
			},
		);
	},
	review: async (session, report, { rejudge }) => {
		const judge = reviewJudge();
		if (judge === "off") return;
		await review(session, report, judge, rejudge);
		if (judge === "external" && !configured())
			report("  外部整理接口未启用，请配置独立于 DERIVE_TOKEN 的 REVIEW_TOKEN");
	},
};

/**
 * 「中断」由未完成记录和写者身份判定：当前写者不属于这次运行。
 */
export type TaskOutcome = "running" | "interrupted" | "failed" | "done";

/**
 * 一次运行在页面上的样子。
 *
 * 时刻和用时**在库里算好**：服务端直出和浏览器水合各算一次的话，服务端的时区和浏览器
 * 不同就会渲染出两个不一样的字符串，而 React 只会在控制台打一条警告。
 */
export type TaskRunView = {
	id: number;
	trigger: TaskTrigger | null;
	requestedBy: string | null;
	processed: number | null;
	kind: TaskKind;
	/** 同步读的是哪个适配器；其余两种是空串 */
	source: string;
	/** 开始时刻，`YYYY-MM-DD HH:MM` */
	startedAt: string;
	/** 开始到现在过了多少秒，按库的时钟算 */
	ageSeconds: number;
	/** 用时秒数；还在跑和中断的那一行没有用时 */
	seconds: number | null;
	error: string | null;
	outcome: TaskOutcome;
};

/**
 * 一种任务在任务台上的一栏：它跑过的记录里的一页，最新的一次在最前面。
 *
 * 给的是一页，连同这一栏一共几页、一共跑过几次：跑过几百次的一栏也要能一直往前
 * 翻到头（`/data` 同一条规矩）。
 *
 * 不带日志。一轮整理能输出上千行，而任务台正在跑的时候每两秒重新载入一次——
 * 日志按需单取（`taskLog`），页面上也只在打开某一次的日志时才用得到。
 */
export type TaskLane = {
	kind: TaskKind;
	/**
	 * 这一栏最近的那一次，不随翻到第几页变。
	 *
	 * 卡片正面说的是「这一栏此刻怎么样」，那永远是最近这一次；翻到第三页的时候
	 * 拿那一页的第一行来说，卡片就会报一个几天前的结果当现状。
	 */
	latest: TaskRunView | null;
	/** 页码由 `pageAt` 定夺，越界收回最后一页 */
	runs: TablePage<TaskRunView>;
	/** 解析卡片显示当前进度和生效的排班设置。 */
	derivation?: { progress: DeriveProgress; automatic: boolean };
};

/** 每一栏要看第几页。没说的那一栏是第一页。 */
export type TaskPages = Partial<Record<TaskKind, number>>;

/** 任务台一次载入要的全部。 */
type TasksState = {
	lanes: TaskLane[];
	/**
	 * 此刻有没有人在跑（按运行记录的身份核对锁的持有者）。页面照它决定轮询快慢，以及
	 * 「立即运行」能不能按——跑着的时候按下去只会被回绝。
	 */
	running: boolean;
	/**
	 * 整理此刻谁在判（`src/corpus/vocabulary.ts`）。任务台要它是因为 `off` 的时候
	 * 后台那一轮直接返回（`jobs.ts`），「现在跑一次」按下去什么都不会发生——
	 * 按钮得先知道这件事，才不至于画成一个按了没反应的按钮。
	 */
	judge: Judge;
};

type StoredRun = Omit<TaskRunView, "outcome">;

/** 未完成的运行，只有拿到锁的那个连接明确登记了它的身份，才算正在运行。 */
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
		// 锁住当前运行行，再读拿到锁的那个连接；收尾在这次观察完成后才能更新行、释放锁。
		const heads = await readTaskHeads(store);
		const owners = await corpusSessionOwners(store);
		const active = owners.length > 0;
		/** 逐个字段写出来，行上别的列不跟着发到页面。 */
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

/** 当前标准下的解析进度。后台任务用它决定这一轮有没有活，任务台用它画进度。 */
export async function deriveProgress(): Promise<DeriveProgress> {
	return withReadSnapshot("all", progress);
}

/**
 * 任务进程保留完整输出，定时写入快照；完成时和运行结果一起保存。
 *
 * 同一时刻只写一份快照，后来的不能被先前的覆盖。进度写入失败不会丢掉内存里的输出。
 */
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

/**
 * 一条错误连同它的来由，外层在前。
 *
 * 只取最外层那一句会把发生的事丢掉：加载数据源失败时，外层说的是「读取数据源
 * company-adapter 失败」，而 `cause` 里的才是具体的模块加载错误。
 */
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
	const { done, total, staging } = await progress(client);
	return done !== total || staging;
}

/** 一次跑完的任务。`failure` 是那一行上的失败原因，成功是 null。 */
type TaskResult = { runId: number; failure: string | null };

/** 在同一事务中检查是否应启动、登记持锁者并发布运行记录。 */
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
		// 运行行发布前，拿到锁的那个连接先登记自己的运行身份。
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

/**
 * 跑一次任务，跑完才返回。已经有写者在跑时：`wait` 为 false 返回 `null`，
 * 为 true 排队等。
 *
 * 任务执行失败写入运行记录并返回 failure；取得会话或创建运行记录失败时抛出错误。
 * 任务执行后记录失败的错误写入服务端日志。
 * 过程同时回显到 `echo`（命令行给标准输出，后台任务不给）。`rejudge` 只有整理用：
 * 这一轮把这个范围里的词退回重新判定。
 */
export async function runTask<K extends TaskKind>(
	kind: K,
	options: TaskOrigin & {
		wait?: boolean;
		part?: K extends "sync" ? SyncPart : never;
		echo?: Report;
		rejudge?: K extends "review" ? Rejudge | null : never;
	},
): Promise<TaskResult | null> {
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
					part: options.part ?? "all",
					runId,
					source,
				});
			} catch (error) {
				const chain = causeChain(error);
				failure = chain[0] ?? String(error);
				// 来由逐层进日志：一句话装不下的诊断，本来就该是多行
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
}
