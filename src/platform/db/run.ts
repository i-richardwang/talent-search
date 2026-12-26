import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
	isTerminalEvent,
	RUN_INTERRUPTED,
	type RunEvent,
	type RunKind,
	type RunStatus,
	type RunTerminal,
} from "#/kernel/run";
import { db, pool } from "#/platform/db";
import type { Queryable } from "./transaction";

/** 连接池、事务里的连接与 drizzle 的库或事务都能当它用。 */
export type RunStore = Queryable | Pick<typeof db, "execute">;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type RunRow = {
	id: string;
	kind: RunKind;
	subjectId: string;
	ownerId: string | null;
	status: RunStatus;
	/** 运行中但租约已过期：持有它的进程没了。按数据库时钟算。 */
	expired: boolean;
	cancelRequested: boolean;
	error: string | null;
	result: unknown;
	startedAt: string;
};

/** 同一对象已有一次运行在跑。 */
export class RunConflict extends Error {}
/** 这个账号同时在跑的同类运行到了上限。 */
export class RunCapExceeded extends Error {}
/** 服务要退出而中止运行时，signal.reason 是它；其余的中止都是有人请求停止。 */
export class RunShutdown extends Error {}

const LEASE_MS = 60_000;
const BEAT_MS = 10_000;
const FLUSH_MS = 400;
const FOLLOW_POLL_MS = 1_000;
/** 服务退出时等运行收尾的上限；容器给的退出时间有限，还要留给队列与连接池。 */
const SHUTDOWN_GRACE_MS = 5_000;

const dialect = new PgDialect();

async function query<T extends Record<string, unknown>>(
	store: RunStore,
	statement: SQL,
): Promise<T[]> {
	if ("execute" in store) return (await store.execute(statement)).rows as T[];
	const { sql: text, params } = dialect.sqlToQuery(statement);
	return (await store.query<T>(text, params)).rows;
}

const seconds = (ms: number) => sql`make_interval(secs => ${ms / 1000})`;

const COLUMNS = sql`id, kind, subject_id as "subjectId", owner_id as "ownerId", status,
	(status = 'running' and lease_until < now()) as expired,
	cancel_requested_at is not null as "cancelRequested", error, result,
	to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "startedAt"`;

type Live = {
	row: RunRow;
	controller: AbortController;
	/** null 表示本进程不再持有这次运行，订阅方回到库里续读。 */
	listeners: Set<(event: RunEvent | null) => void>;
	seq: number;
	pending: RunEvent[];
	writing: Promise<void>;
	flushMs: number;
	timer: ReturnType<typeof setTimeout> | null;
	beat: ReturnType<typeof setInterval>;
	leaseTimer: ReturnType<typeof setTimeout>;
	released: PromiseWithResolvers<void>;
};

// 挂在 globalThis 上：开发服务器热重载重新执行本模块时，在跑的运行不丢订阅与取消句柄。
const HELD = Symbol.for("talent-search.runs");
const registry = globalThis as { [HELD]?: Map<string, Live> };
registry[HELD] ??= new Map();
const held = registry[HELD];

/** 读的时候算出的状态：租约过期的运行按中断看，不改库。 */
export function effectiveStatus(
	row: Pick<RunRow, "status" | "expired" | "error">,
): { status: RunStatus; error: string | null } {
	return row.status === "running" && row.expired
		? { status: "failed", error: RUN_INTERRUPTED }
		: { status: row.status, error: row.error };
}

/** 没人收尾就没了的运行：租约已过期，或已经被改记为中断。 */
export const wasInterrupted = (
	row: Pick<RunRow, "status" | "expired" | "error">,
) => effectiveStatus(row).error === RUN_INTERRUPTED;

/** 把租约过期的运行改记为中断并补上结束事件。只在发起与取消这类写入路径上调用，读取路径一律不改库。 */
export async function expireStale(
	store: RunStore,
	kind: RunKind,
	subjectId: string,
): Promise<void> {
	await query(
		store,
		sql`with stale as (
			update run set status = 'failed', error = ${RUN_INTERRUPTED}, finished_at = now()
			where kind = ${kind} and subject_id = ${subjectId} and status = 'running' and lease_until < now()
			returning id
		)
		insert into run_event (run_id, seq, type, payload)
		select stale.id, coalesce((select max(e.seq) from run_event e where e.run_id = stale.id), 0) + 1,
			'failed', jsonb_build_object('error', ${RUN_INTERRUPTED}::text)
		from stale`,
	);
}

type StartRunBase = {
	kind: RunKind;
	subjectId: string;
	ownerId?: string | null;
	leaseMs?: number;
};

/**
 * 登记一次运行。同一对象已有运行在跑时抛 RunConflict；上一次的租约过期了就先把它记为中断。
 * 可以放在调用方的事务里与业务写入一起提交；提交后再用 holdRun 接手续租。
 * maxActivePerOwner 须在事务里用：靠事务级锁让同一账号的并发发起逐个计数。
 */
export function startRun(
	input: StartRunBase & { maxActivePerOwner: number },
	store: RunStore,
): Promise<RunRow>;
export function startRun(
	input: StartRunBase & { maxActivePerOwner?: undefined },
	store?: RunStore,
): Promise<RunRow>;
export async function startRun(
	input: StartRunBase & { maxActivePerOwner?: number },
	store: RunStore = db,
): Promise<RunRow> {
	const { kind, subjectId, ownerId = null, maxActivePerOwner } = input;
	if (maxActivePerOwner !== undefined && (store === db || store === pool))
		return db.transaction((tx) =>
			startRun({ ...input, maxActivePerOwner }, tx),
		);
	await expireStale(store, kind, subjectId);
	if (maxActivePerOwner !== undefined && ownerId !== null) {
		await query(
			store,
			sql`select pg_advisory_xact_lock(hashtextextended(
				'talent_run_cap:' || current_schema() || ':' || ${kind}::text || ':' || ${ownerId}::text, 0))`,
		);
		const [active] = await query<{ n: number }>(
			store,
			sql`select count(*)::int as n from run
				where owner_id = ${ownerId} and kind = ${kind} and status = 'running' and lease_until >= now()`,
		);
		if ((active?.n ?? 0) >= maxActivePerOwner) throw new RunCapExceeded();
	}
	const [row] = await query<RunRow>(
		store,
		sql`insert into run (kind, subject_id, owner_id, lease_until)
			values (${kind}, ${subjectId}, ${ownerId}, now() + ${seconds(input.leaseMs ?? LEASE_MS)})
			on conflict (kind, subject_id) where status = 'running' do nothing
			returning ${COLUMNS}`,
	);
	if (!row) throw new RunConflict();
	return row;
}

/** 续租并带回是否有人请求取消；运行已不在跑（被别处结束或记为中断）时同样按取消处理，持有方应当停手。 */
export async function renewRunLease(
	runId: string,
	leaseMs: number = LEASE_MS,
	store: RunStore = db,
): Promise<{ cancelled: boolean }> {
	const [row] = await query<{ cancelled: boolean }>(
		store,
		sql`update run set lease_until = now() + ${seconds(leaseMs)}
			where id = ${runId} and status = 'running'
			returning cancel_requested_at is not null as cancelled`,
	);
	return { cancelled: row?.cancelled ?? true };
}

type RenewFn = typeof renewRunLease;
let fakeRenew: RenewFn | undefined;
export function setRenewRunLeaseForTests(fn: RenewFn): () => void {
	if (process.env.NODE_ENV !== "test")
		throw new Error("setRenewRunLeaseForTests 仅限测试环境");
	const previous = fakeRenew;
	fakeRenew = fn;
	return () => {
		fakeRenew = previous;
	};
}

export type HeldRun = RunRow & { signal: AbortSignal };

/**
 * 在本进程接手一次已登记的运行：定时续租，别的实例请求取消时经续租发现并中止 signal，
 * 事件攒一小段时间成批落库。运行结束须调用 finishRun，否则租约到期后按中断处理。
 */
export function holdRun(
	row: RunRow,
	{
		leaseMs = LEASE_MS,
		beatMs = BEAT_MS,
		flushMs = FLUSH_MS,
	}: { leaseMs?: number; beatMs?: number; flushMs?: number } = {},
): HeldRun {
	const controller = new AbortController();
	const renew = fakeRenew ?? renewRunLease;
	let leaseUntil = performance.now() + leaseMs;
	let inFlight = false;
	const armLeaseTimer = () => {
		const timer = setTimeout(
			() => controller.abort(),
			Math.max(0, leaseUntil - performance.now()),
		);
		timer.unref?.();
		return timer;
	};
	const live: Live = {
		row,
		controller,
		listeners: new Set(),
		seq: 0,
		pending: [],
		writing: Promise.resolve(),
		flushMs,
		timer: null,
		leaseTimer: armLeaseTimer(),
		beat: setInterval(() => {
			if (performance.now() >= leaseUntil) {
				controller.abort();
				return;
			}
			if (inFlight) return;
			inFlight = true;
			const attemptedAt = performance.now();
			renew(row.id, leaseMs)
				.then(
					({ cancelled }) => {
						if (held.get(row.id) !== live) return;
						leaseUntil = Math.max(leaseUntil, attemptedAt + leaseMs);
						if (cancelled || performance.now() >= leaseUntil) {
							controller.abort();
							return;
						}
						clearTimeout(live.leaseTimer);
						live.leaseTimer = armLeaseTimer();
					},
					(error) => {
						console.error(`运行 ${row.id} 没能续租：`, error);
						if (performance.now() >= leaseUntil) controller.abort();
					},
				)
				.finally(() => {
					inFlight = false;
				});
		}, beatMs),
		released: Promise.withResolvers(),
	};
	live.beat.unref?.();
	held.set(row.id, live);
	return { ...row, signal: controller.signal };
}

function broadcast(live: Live, event: RunEvent | null) {
	for (const listener of live.listeners) {
		try {
			listener(event);
		} catch {
			live.listeners.delete(listener);
		}
	}
}

function saveEvents(store: RunStore, runId: string, batch: RunEvent[]) {
	return query(
		store,
		sql`insert into run_event (run_id, seq, type, payload)
			select ${runId}, e.seq, e.type, e.payload::jsonb
			from unnest(${sql.param(batch.map((e) => e.seq))}::int[],
				${sql.param(batch.map((e) => e.type))}::text[],
				${sql.param(batch.map((e) => JSON.stringify(e.payload)))}::text[]) as e(seq, type, payload)
			on conflict (run_id, seq) do nothing`,
	);
}

function flush(live: Live): Promise<void> {
	if (live.timer) {
		clearTimeout(live.timer);
		live.timer = null;
	}
	live.writing = live.writing.then(async () => {
		const batch = [...live.pending];
		if (batch.length === 0) return;
		try {
			await saveEvents(db, live.row.id, batch);
			// 写入期间新追加的事件排在 batch 之后，留给下一次。
			live.pending = live.pending.slice(batch.length);
		} catch (error) {
			console.error(`运行 ${live.row.id} 的事件没能写入：`, error);
		}
	});
	return live.writing;
}

/**
 * 追加一条事件：本进程的订阅方立刻收到，落库稍后成批进行；别的实例与断线重连的订阅方按 seq 从库里续读。
 * 只能对本进程持有的运行调用。
 */
export function appendRunEvent(
	runId: string,
	type: string,
	payload: unknown,
): RunEvent {
	const live = held.get(runId);
	if (!live) throw new Error(`运行 ${runId} 不在本进程，不能追加事件`);
	const event: RunEvent = { seq: ++live.seq, type, payload };
	live.pending.push(event);
	live.timer ??= setTimeout(() => void flush(live), live.flushMs);
	broadcast(live, event);
	return event;
}

export type Finish = {
	status: RunTerminal;
	error?: string | null;
	result?: unknown;
	/** 结束事件带给订阅方的内容；缺省为 { error, result }。 */
	payload?: unknown;
	/** 过程事件用完即弃（定稿已写进业务表）：结束时只留结束事件。 */
	compact?: boolean;
	/**
	 * 与结束状态同一事务提交的业务写入；它抛错则整体回滚，运行仍在跑。
	 * 结束事件要带上刚写下的内容（如消息编号）时由它返回 payload。
	 */
	within?: (tx: Tx) => Promise<{ payload: unknown } | undefined>;
};

/**
 * 结束一次运行：状态、结果与结束事件一个事务写下，提交后通知本进程订阅方并停止续租。
 * 运行已被别处结束或记为中断时返回 false，within 不会提交。
 */
export async function finishRun(
	runId: string,
	{ status, error = null, result, payload, compact, within }: Finish,
): Promise<boolean> {
	const live = held.get(runId);
	if (live) await flush(live);
	let event: RunEvent | null = null;
	try {
		event = await db.transaction(async (tx) => {
			const [done] = await query<{ id: string }>(
				tx,
				sql`update run set status = ${status}, error = ${error},
						result = ${result === undefined ? null : JSON.stringify(result)}::jsonb, finished_at = now()
					where id = ${runId} and status = 'running' returning id`,
			);
			if (!done) return null;
			const written = await within?.(tx);
			const terminal = written?.payload ??
				payload ?? { error, result: result ?? null };
			const [top] = await query<{ seq: number }>(
				tx,
				sql`select coalesce(max(seq), 0)::int as seq from run_event where run_id = ${runId}`,
			);
			// 结束事件的 seq 须大于订阅方收到过的任何一条，清掉过程事件之前先取号。
			const seq = Math.max(live?.seq ?? 0, top?.seq ?? 0) + 1;
			if (compact)
				await query(tx, sql`delete from run_event where run_id = ${runId}`);
			// 中途没写进去的事件随收尾一起补上，订阅方与日志不缺行。
			else if (live?.pending.length)
				await saveEvents(tx, runId, [...live.pending]);
			await query(
				tx,
				sql`insert into run_event (run_id, seq, type, payload)
					values (${runId}, ${seq}, ${status}, ${JSON.stringify(terminal)}::jsonb)`,
			);
			return { seq, type: status, payload: terminal };
		});
	} catch (failure) {
		if (within) throw failure;
		console.error(`运行 ${runId} 没能收尾：`, failure);
	}
	// within 抛错时运行还在跑，句柄留给调用方改记失败；其余情况本进程都不再持有它。
	if (live) release(live, event);
	return event !== null;
}

function release(live: Live, terminal: RunEvent | null) {
	clearInterval(live.beat);
	clearTimeout(live.leaseTimer);
	if (live.timer) clearTimeout(live.timer);
	live.timer = null;
	held.delete(live.row.id);
	broadcast(live, terminal);
	live.listeners.clear();
	live.released.resolve();
}

/**
 * 服务退出前中止本进程持有的全部运行，短暂等它们各自写下结束状态。
 * 等不到的不强求：租约到期后按中断处理。
 */
export async function abortHeldRuns(
	graceMs = SHUTDOWN_GRACE_MS,
): Promise<void> {
	const lives = [...held.values()];
	if (lives.length === 0) return;
	for (const { controller } of lives)
		controller.abort(new RunShutdown("服务正在退出"));
	const settled = new AbortController();
	void Promise.all(lives.map(({ released }) => released.promise)).then(() =>
		settled.abort(),
	);
	await sleep(graceMs, settled.signal);
}

/**
 * 请求取消：记进库里，持有它的实例下一次续租时停手；恰在本进程的立刻中止。
 * ownerId 传 undefined 表示不限发起人（系统任务）。返回是否有运行被请求取消。
 */
export async function requestCancelRun({
	kind,
	subjectId,
	ownerId,
}: {
	kind: RunKind;
	subjectId: string;
	ownerId?: string | null;
}): Promise<boolean> {
	await expireStale(db, kind, subjectId);
	const rows = await query<{ id: string }>(
		db,
		sql`update run set cancel_requested_at = coalesce(cancel_requested_at, now())
			where kind = ${kind} and subject_id = ${subjectId} and status = 'running'
				${ownerId === undefined ? sql`` : sql`and owner_id is not distinct from ${ownerId}`}
			returning id`,
	);
	for (const { id } of rows) held.get(id)?.controller.abort();
	return rows.length > 0;
}

export async function readRun(
	runId: string,
	store: RunStore = db,
): Promise<RunRow | null> {
	const [row] = await query<RunRow>(
		store,
		sql`select ${COLUMNS} from run where id = ${runId}`,
	);
	return row ?? null;
}

/** 这个对象最近的一次运行。 */
export async function latestRun(
	kind: RunKind,
	subjectId: string,
	store: RunStore = db,
): Promise<RunRow | null> {
	const [row] = await query<RunRow>(
		store,
		sql`select ${COLUMNS} from run where kind = ${kind} and subject_id = ${subjectId}
			order by created_at desc, id desc limit 1`,
	);
	return row ?? null;
}

export async function readRunEvents(
	runId: string,
	afterSeq = 0,
	store: RunStore = db,
): Promise<RunEvent[]> {
	return query<RunEvent>(
		store,
		sql`select seq, type, payload from run_event
			where run_id = ${runId} and seq > ${afterSeq} order by seq`,
	);
}

async function concluded(runId: string): Promise<boolean> {
	const [row] = await query<{ id: string }>(
		db,
		sql`select run_id as id from run_event
			where run_id = ${runId} and type in ('done', 'stopped', 'failed') limit 1`,
	);
	return row !== undefined;
}

/** 仅删除库中 run 行并返回被删运行编号；调用方须在事务提交后调用 releaseRuns 释放内存句柄。 */
export async function deleteRuns(
	kind: RunKind,
	subjectIds: readonly string[],
	store: RunStore = db,
): Promise<string[]> {
	if (subjectIds.length === 0) return [];
	const rows = await query<{ id: string }>(
		store,
		sql`delete from run where kind = ${kind} and subject_id = any(${sql.param([...subjectIds])}::text[]) returning id`,
	);
	return rows.map((one) => one.id);
}

/** 事务提交后调用：中止并释放本进程持有的对应运行句柄。 */
export function releaseRuns(runIds: readonly string[]): void {
	for (const id of runIds) {
		const live = held.get(id);
		if (!live) continue;
		live.controller.abort();
		release(live, null);
	}
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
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

/**
 * 按 seq 顺序把一次运行在 afterSeq 之后的事件交给 onEvent，直到交出结束事件或 signal 中止。
 * 运行在本进程时新事件即刻送达；在别的实例上或已经结束时从库里读，隔一小段时间看一次。
 * 运行没写下结束事件就没了（租约过期）时补一条中断的结束事件，库里不改。
 */
export async function followRun(
	runId: string,
	afterSeq: number,
	onEvent: (event: RunEvent) => void,
	signal: AbortSignal,
): Promise<void> {
	let last = afterSeq;
	let ended = false;
	const deliver = (event: RunEvent) => {
		if (ended || signal.aborted || event.seq <= last) return;
		last = event.seq;
		if (isTerminalEvent(event.type)) ended = true;
		onEvent(event);
	};

	while (!ended && !signal.aborted) {
		const live = held.get(runId);
		if (live) {
			const settled = Promise.withResolvers<void>();
			let buffered: RunEvent[] | null = [];
			const listener = (event: RunEvent | null) => {
				if (!event) return settled.resolve();
				if (buffered) buffered.push(event);
				else deliver(event);
				if (isTerminalEvent(event.type)) settled.resolve();
			};
			const stop = () => settled.resolve();
			live.listeners.add(listener);
			signal.addEventListener("abort", stop, { once: true });
			try {
				await flush(live);
				// 落库失败的事件还在内存里：与库里读到的并在一起按 seq 交出。
				const unsaved = live.pending.filter((e) => e.seq > last);
				for (const event of await readRunEvents(runId, last)) deliver(event);
				for (const event of unsaved) deliver(event);
				for (const event of buffered) deliver(event);
				buffered = null;
				// 订阅之前就已收尾的运行不会再广播：回到库里读结束事件。
				if (!ended && held.get(runId) === live) await settled.promise;
			} finally {
				live.listeners.delete(listener);
				signal.removeEventListener("abort", stop);
			}
			continue;
		}
		for (const event of await readRunEvents(runId, last)) deliver(event);
		if (ended || signal.aborted) return;
		const row = await readRun(runId);
		const state = row ? effectiveStatus(row) : null;
		if (state?.status !== "running") {
			// 结束事件与状态同一事务提交：状态已结束就再读一次，仍没有才是租约过期没人收尾。
			for (const event of await readRunEvents(runId, last)) deliver(event);
			// 库里有结束事件而这里没读到，是订阅方上次已经收过它了，不再补一条。
			if (!ended && !(await concluded(runId)))
				deliver({
					seq: last + 1,
					type: state?.status ?? "failed",
					payload: {
						error: state ? state.error : RUN_INTERRUPTED,
						result: row?.result ?? null,
					},
				});
			return;
		}
		await sleep(FOLLOW_POLL_MS, signal);
	}
}
