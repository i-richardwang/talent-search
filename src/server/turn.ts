import "@tanstack/react-start/server-only";
import { randomBytes } from "node:crypto";
import { and, eq, isNull, not, sql } from "drizzle-orm";
import { judgeSegments } from "#/agents/search/judge";
import { UnansweredError, understand } from "#/agents/search/understand";
import { db } from "#/db";
import type { SearchTurn } from "#/db/schema";
import { searchTurn } from "#/db/schema";
import { endpointFault } from "#/platform/ai/endpoint";
import { profileConfigured } from "#/platform/ai/router";
import type { AttemptFault } from "#/search/attempt-fault";
import { compileCondition } from "#/search/execute";
import { historyLines } from "#/search/history";
import type { TurnNotes } from "#/search/intent";
import { keywordsOf } from "#/search/keywords";
import { labelsInSentence } from "#/search/query";
import { vocabulary } from "#/search/search";
import {
	activeConditions,
	hasConditions,
	type QueryInput,
	queryOfSpec,
	type SearchSpec,
} from "#/search/spec";
import type { TraceStep } from "#/search/trace";
import { agentTools } from "./agent-tools";
import { recordSearch } from "./audit";
import { companyFacts, streamFacts } from "./discover";
import { type Reader, type RecordStep, reader } from "./reading";
import { ScoreUnavailable, scoreEvidence } from "./scoring";

function newId() {
	return randomBytes(8).toString("base64url");
}

export type SearchMode = "conversation" | "keyword";

export type Turn = {
	id: string;
	mode: SearchMode;
	title: string | null;
	said: string | null;
	/** null 表示模型理解尚未完成 */
	spec: SearchSpec | null;
	notes: TurnNotes | null;
	trace: TraceStep[] | null;
	startedAt: number | null;
	fault: AttemptFault | null;
	settled: boolean;
	at: number;
};

export type Progress = { trace: TraceStep[]; startedAt: number | null };

export type Attempt = Progress & {
	fault: AttemptFault | null;
	settled: boolean;
};

type Db = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

async function insertTurn(
	tx: Db,
	row: {
		owner: string;
		parent: SearchTurn | null;
		rawText: string | null;
		spec: SearchSpec | null;
		run: boolean;
	},
): Promise<SearchTurn> {
	const id = newId();
	const [inserted] = await tx
		.insert(searchTurn)
		.values({
			id,
			ownerId: row.owner,
			rootTurnId: row.parent ? row.parent.rootTurnId : id,
			parentTurnId: row.parent?.id ?? null,
			rawText: row.rawText,
			spec: row.spec,
			...(row.run && {
				attempt: newId(),
				attemptStartedAt: sql`now()`,
				trace: [],
			}),
		})
		.returning();
	if (!inserted) throw new Error("查询记录没能写入");
	return inserted;
}

async function getRow(id: string, tx: Db = db): Promise<SearchTurn | null> {
	const [row] = await tx.select().from(searchTurn).where(eq(searchTurn.id, id));
	return row ?? null;
}

function turnOf(owner: string, id: string) {
	return and(eq(searchTurn.id, id), eq(searchTurn.ownerId, owner));
}

function searched(input: QueryInput): string {
	if (input.kind === "sentence") return input.text;
	return labelsInSentence(activeConditions(input.spec));
}

/** 锁住链尾再读取状态，追加与模型补全在这条记录上串行化。调用方已持有链头锁。 */
async function tailOf(tx: Db, rootTurnId: string): Promise<SearchTurn> {
	const [tail] = await tx
		.select()
		.from(searchTurn)
		.where(
			and(
				eq(searchTurn.rootTurnId, rootTurnId),
				sql`not exists (select 1 from ${searchTurn} next
					where next.parent_turn_id = ${searchTurn.id})`,
			),
		)
		.for("update");
	if (!tail) throw new Error("查询记录链没有末轮");
	return tail;
}

function modeOf(rootRawText: string | null | undefined): SearchMode {
	return rootRawText ? "conversation" : "keyword";
}

function admit(mode: SearchMode, input: QueryInput) {
	if (mode === "keyword") {
		if (input.kind === "sentence")
			throw new Error("关键词搜索不收一句话的需求");
		if (!("conditions" in input.spec) || !keywordsOf(input.spec.conditions))
			throw new Error("关键词搜索只收关键词框里写得出的条件");
		return;
	}
	if (input.kind === "spec" && !hasConditions(input.spec))
		throw new Error("请至少保留一条搜索条件");
}

/**
 * 持久化前校验每条条件的 where 白名单：RPC 入参与模型输出均不可信，且记录不可变。
 * 已停用且只因部署未开放对应模块而不能执行的历史条件照常保留，模块恢复后可再启用。
 */
async function admitWhere(input: QueryInput) {
	if (input.kind !== "spec" || !("query" in input.spec)) return;
	for (const c of input.spec.query.conditions) {
		const result = await compileCondition(c);
		if (!result.ok && !(c.off && result.disabledModule))
			throw new Error(`搜索条件「${c.label}」不能执行：${result.problem}`);
	}
}

function needsConfirming(mode: SearchMode, spec: SearchSpec): boolean {
	return (
		mode === "conversation" &&
		profileConfigured("understanding") &&
		queryOfSpec(spec).conditions.some((c) => !c.off && c.seek?.criterion)
	);
}

/** 借链头行锁与唯一 parent_turn_id 保证查询链线性不分叉；返回的 attempt 须在事务提交后再交给 processTurn。 */
export async function createTurn(
	owner: string,
	input: QueryInput,
	from?: string,
): Promise<{ turnId: string; attempt: string | null }> {
	await admitWhere(input);
	return db.transaction(async (tx) => {
		const text = input.kind === "sentence" ? input.text : null;
		const spec = input.kind === "spec" ? input.spec : null;
		await recordSearch(tx, owner, searched(input));
		if (!from) {
			admit(modeOf(text), input);
			const head = await insertTurn(tx, {
				owner,
				parent: null,
				rawText: text,
				spec,
				run: text !== null,
			});
			return { turnId: head.id, attempt: head.attempt };
		}

		const [viewed] = await tx
			.select({ rootTurnId: searchTurn.rootTurnId })
			.from(searchTurn)
			.where(turnOf(owner, from));
		const [root] = viewed
			? await tx
					.select()
					.from(searchTurn)
					.where(eq(searchTurn.id, viewed.rootTurnId))
					.for("update")
			: [];
		// 获取链头锁后重读 from 行，防止等待锁期间该轮已被并发操作取代
		const seen = root ? await getRow(from, tx) : null;
		if (!root || !seen) throw new Error("要修改的查询记录不存在");
		const mode = modeOf(root.rawText);
		admit(mode, input);

		let tail: SearchTurn | null = await tailOf(tx, seen.rootTurnId);
		if (tail.spec === null) {
			await tx.delete(searchTurn).where(eq(searchTurn.id, tail.id));
			tail = tail.parentTurnId ? await getRow(tail.parentTurnId, tx) : null;
		} else if (tail.attempt !== null && !tail.attemptDone) {
			await tx
				.update(searchTurn)
				.set({
					attempt: null,
					attemptStartedAt: null,
					attemptHeartbeatAt: null,
					attemptFault: null,
					trace: null,
				})
				.where(eq(searchTurn.id, tail.id));
		}
		// 未理解轮只可能位于链尾；若用户正查看该轮，则以删除后的新链尾作为基线
		const base = seen.spec ? seen : tail;
		if (!base && spec) throw new Error("还没有可以修改的搜索条件");

		let parent = tail;
		if (text !== null && base && tail && base.id !== tail.id)
			parent = await insertTurn(tx, {
				owner,
				parent: tail,
				rawText: null,
				spec: base.spec,
				run: false,
			});
		const turn = await insertTurn(tx, {
			owner,
			parent,
			rawText: text,
			spec,
			run: spec === null || needsConfirming(mode, spec),
		});
		return { turnId: turn.id, attempt: turn.attempt };
	});
}

/** 心跳续租间隔与租约超时；独立于模型请求超时，排队和等待模型响应期间持续续租。 */
const HEARTBEAT_MS = 10_000;
const LEASE_MS = 60_000;

const lastBeat = sql`coalesce(${searchTurn.attemptHeartbeatAt}, ${searchTurn.attemptStartedAt})`;

/** 租约过期视同进程中断，允许重试换发 attempt 令牌以隔离旧进程。 */
const abandoned = sql`(${searchTurn.attempt} is not null
	and not ${searchTurn.attemptDone}
	and ${searchTurn.attemptFault} is null
	and ${lastBeat} < now() - make_interval(secs => ${LEASE_MS / 1000}))`;

const currentFault = sql<AttemptFault | null>`case when ${abandoned}
	then 'broken' else ${searchTurn.attemptFault} end`;

function ownedBy(turnId: string, attempt: string) {
	return and(
		eq(searchTurn.id, turnId),
		eq(searchTurn.attempt, attempt),
		not(searchTurn.attemptDone),
		isNull(searchTurn.attemptFault),
	);
}

/** 发起方可以中途停下这次处理（记为已停止、可重试），并逐步收到对用户的进度说法。 */
export type TurnWatch = {
	signal?: AbortSignal;
	onStep?: (step: TraceStep) => void;
};

export async function processTurn(
	turnId: string,
	attempt: string,
	watch: TurnWatch = {},
) {
	let fault: AttemptFault | null;
	const replaced = new AbortController();
	const stop = () => replaced.abort();
	watch.signal?.addEventListener("abort", stop, { once: true });
	if (watch.signal?.aborted) stop();
	const stopBeating = keepAlive(turnId, attempt, replaced);
	try {
		fault = await performAttempt(turnId, attempt, replaced, watch.onStep);
		if (fault === null && watch.signal?.aborted) fault = "stopped";
	} catch (error) {
		console.error(`AI 处理查询失败（记录 ${turnId}）：`, error);
		fault = faultOf(error);
	} finally {
		watch.signal?.removeEventListener("abort", stop);
		await stopBeating();
	}
	if (!fault) return;
	try {
		await db
			.update(searchTurn)
			.set({ attemptFault: fault })
			.where(ownedBy(turnId, attempt));
	} catch (error) {
		console.error(`AI 处理查询的失败原因没能写入（记录 ${turnId}）：`, error);
	}
}

function keepAlive(turnId: string, attempt: string, replaced: AbortController) {
	let beating: Promise<void> | null = null;
	const beat = () => {
		beating ??= db
			.update(searchTurn)
			.set({ attemptHeartbeatAt: sql`now()` })
			.where(ownedBy(turnId, attempt))
			.returning({ id: searchTurn.id })
			.then(
				(rows) => {
					if (rows.length === 0) replaced.abort();
				},
				(error) => {
					console.error(`AI 处理续租失败（记录 ${turnId}）：`, error);
				},
			)
			.finally(() => {
				beating = null;
			});
	};
	beat();
	const timer = setInterval(beat, HEARTBEAT_MS);
	return async () => {
		clearInterval(timer);
		await beating;
	};
}

type Settled = Partial<Pick<SearchTurn, "spec" | "notes">>;

async function performAttempt(
	turnId: string,
	attempt: string,
	replaced: AbortController,
	onStep: TurnWatch["onStep"],
): Promise<AttemptFault | null> {
	if (!profileConfigured("understanding")) return "unconfigured";
	const row = await getRow(turnId);
	if (row?.attempt !== attempt) return null;
	const record: RecordStep = async (step, persist) => {
		const written = await db.transaction(async (tx) => {
			// 与 createTurn 统一先锁链头，保证运行归属核验、trace 追加与判定结论在同一事务内原子生效
			if (persist)
				await tx
					.select({ id: searchTurn.id })
					.from(searchTurn)
					.where(eq(searchTurn.id, row.rootTurnId))
					.for("update");
			const rows = await tx
				.update(searchTurn)
				.set({
					trace: sql`${searchTurn.trace} || ${JSON.stringify([step])}::jsonb`,
				})
				.where(ownedBy(turnId, attempt))
				.returning({ id: searchTurn.id });
			if (rows.length === 0) return false;
			await persist?.(tx);
			return true;
		});
		if (!written) {
			replaced.abort();
			replaced.signal.throwIfAborted();
		}
		onStep?.(step);
	};
	const reading = reader({
		rootTurnId: row.rootTurnId,
		record,
		judge: judgeSegments,
	});
	let settled: Settled;
	try {
		settled =
			row.rawText !== null
				? await understandTurn(
						row,
						row.rawText,
						record,
						reading,
						replaced.signal,
					)
				: {};
		const spec = settled.spec ?? row.spec;
		if (spec) {
			const query = queryOfSpec(spec);
			const read = await reading.read(query, replaced.signal);
			if (read.kind === "read") {
				try {
					await scoreEvidence(query, row.rootTurnId, record, replaced.signal);
				} catch (error) {
					if (!(error instanceof ScoreUnavailable)) throw error;
					await record({ at: Date.now(), tool: "score", unavailable: true });
				}
			}
		}
	} catch (error) {
		if (replaced.signal.aborted) return null;
		throw error;
	}
	await db
		.update(searchTurn)
		.set({ ...settled, attemptDone: true })
		.where(ownedBy(turnId, attempt));
	return null;
}

async function understandTurn(
	row: SearchTurn,
	rawText: string,
	record: RecordStep,
	reading: Reader,
	replaced: AbortSignal,
): Promise<Settled> {
	const earlier = ((await loadThread(row.ownerId, row.id)) ?? []).filter(
		(turn) => turn.id !== row.id,
	);
	const past = earlier.flatMap((turn) =>
		turn.spec
			? [
					{
						said: turn.said,
						conditions: queryOfSpec(turn.spec).conditions,
						notes: turn.notes,
					},
				]
			: [],
	);
	const base = past.at(-1)?.conditions ?? [];

	// 词表读取与模型调用不共用数据库快照，避免长时间等待模型响应时占用连接池连接
	const scope = { chain: row.rootTurnId };
	const [vocab, streams, company] = await Promise.all([
		vocabulary(scope),
		streamFacts(scope),
		companyFacts(scope),
	]);
	const { query, notes } = await understand(
		rawText,
		{ vocab, streams, company, history: historyLines(past) },
		agentTools({ base, record, rootTurnId: row.rootTurnId, reading }),
		replaced,
	);
	return { spec: { query }, notes };
}

function faultOf(error: unknown): AttemptFault {
	const fault = endpointFault(error);
	if (fault) return fault;
	if (error instanceof UnansweredError) return "unanswered";
	return "broken";
}

export async function restartTurn(
	owner: string,
	turnId: string,
): Promise<string | null> {
	const [row] = await db
		.update(searchTurn)
		.set({
			attempt: newId(),
			attemptStartedAt: sql`now()`,
			attemptHeartbeatAt: null,
			attemptFault: null,
			trace: [],
		})
		.where(
			and(
				turnOf(owner, turnId),
				sql`(${searchTurn.attemptFault} is not null or ${abandoned})`,
			),
		)
		.returning({ attempt: searchTurn.attempt });
	return row?.attempt ?? null;
}

export async function loadThread(
	owner: string,
	id: string,
): Promise<Turn[] | null> {
	const { rows } = await db.execute<{
		id: string;
		raw_text: string | null;
		spec: SearchSpec | null;
		notes: TurnNotes | null;
		trace: TraceStep[] | null;
		started_at: number | null;
		fault: AttemptFault | null;
		settled: boolean;
		at: number;
	}>(sql`
		with recursive line as (
			select id, 0 as depth from ${searchTurn}
			where id = (select root_turn_id from ${searchTurn}
				where id = ${id} and owner_id = ${owner})
			union all
			select t.id, line.depth + 1
			from ${searchTurn} t join line on t.parent_turn_id = line.id
		)
		select ${searchTurn.id}, ${searchTurn.rawText},
			${searchTurn.spec}, ${searchTurn.notes}, ${searchTurn.trace},
			(extract(epoch from ${searchTurn.attemptStartedAt}) * 1000)::float8 as started_at,
			${currentFault} as fault,
			(${searchTurn.attempt} is null or ${searchTurn.attemptDone}) as settled,
			(extract(epoch from ${searchTurn.createdAt}) * 1000)::float8 as at
		from line join ${searchTurn} using (id) order by line.depth`);
	if (rows.length === 0) return null;
	const root = rows[0];
	const mode = modeOf(root?.raw_text);
	return rows.map((row) => ({
		id: row.id,
		mode,
		title: root?.raw_text ?? null,
		said: row.raw_text,
		spec: row.spec,
		notes: row.notes,
		trace: row.trace,
		startedAt: row.started_at,
		fault: row.fault,
		settled: row.settled,
		at: row.at,
	}));
}

export async function loadAttempt(
	owner: string,
	id: string,
): Promise<Attempt | null> {
	const [row] = await db
		.select({
			trace: sql<TraceStep[]>`${searchTurn.trace}`,
			startedAt: sql<
				number | null
			>`(extract(epoch from ${searchTurn.attemptStartedAt}) * 1000)::float8`,
			fault: currentFault,
			settled: searchTurn.attemptDone,
		})
		.from(searchTurn)
		.where(and(turnOf(owner, id), sql`${searchTurn.attempt} is not null`));
	return row ?? null;
}

export type RecentSearch = {
	turnId: string;
	spec: SearchSpec | null;
	status: "working" | "failed" | null;
	title: string | null;
	/** 距末轮写入的秒数，在数据库侧计算以保证 SSR 与水合一致 */
	ageSeconds: number;
	at: string;
};

const RECENT_PAGE_MAX = 50;

export type RecentPage = {
	rows: RecentSearch[];
	total: number;
	next: string | null;
};

function recentCursor(raw: unknown): [string, string] | null {
	if (raw == null) return null;
	if (typeof raw !== "string" || raw.length > 160)
		throw new Error("搜索记录游标无效");
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error("搜索记录游标无效");
	}
	if (
		!Array.isArray(value) ||
		value.length !== 2 ||
		typeof value[0] !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value[0]) ||
		!Number.isFinite(Date.parse(value[0])) ||
		typeof value[1] !== "string" ||
		!/^[\w-]{1,64}$/.test(value[1])
	)
		throw new Error("搜索记录游标无效");
	return [value[0], value[1]];
}

export async function listRecent(
	owner: string,
	size: number,
	after?: unknown,
): Promise<RecentPage> {
	const cursor = recentCursor(after);
	const limit = Math.min(Math.max(Math.trunc(size) || 1, 1), RECENT_PAGE_MAX);
	return db.transaction(
		async (store) => {
			const found = await store.execute<{ n: number }>(
				sql`select count(*)::int as n from search_turn
					where parent_turn_id is null and owner_id = ${owner}`,
			);
			const result = await store.execute<
				RecentSearch & { cursorAt: string }
			>(sql`
				select ${searchTurn.id} as "turnId",
					coalesce(${searchTurn.spec}, parent.spec) as spec, root.raw_text as title,
					case when ${searchTurn.attempt} is null or ${searchTurn.attemptDone} then null
						when ${currentFault} is not null then 'failed' else 'working' end as status,
					extract(epoch from now() - ${searchTurn.createdAt})::int as "ageSeconds",
					to_char(${searchTurn.createdAt}, 'YYYY-MM-DD HH24:MI') as at,
					to_char(${searchTurn.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' as "cursorAt"
				from ${searchTurn}
					join search_turn root on root.id = ${searchTurn.rootTurnId}
					left join search_turn parent on parent.id = ${searchTurn.parentTurnId}
				where ${searchTurn.ownerId} = ${owner} and not exists (
					select 1 from search_turn next where next.parent_turn_id = ${searchTurn.id})
				${cursor ? sql`and (${searchTurn.createdAt}, ${searchTurn.id}) < (${cursor[0]}::timestamptz, ${cursor[1]})` : sql``}
				order by ${searchTurn.createdAt} desc, ${searchTurn.id} desc limit ${limit + 1}`);
			const rows = result.rows.slice(0, limit);
			const last = rows.at(-1);
			return {
				total: found.rows[0]?.n ?? 0,
				rows: rows.map(({ cursorAt: _, ...row }) => row),
				next:
					result.rows.length > limit && last
						? JSON.stringify([last.cursorAt, last.turnId])
						: null,
			};
		},
		{ isolationLevel: "repeatable read" },
	);
}

export async function deleteSearch(
	owner: string,
	turnId: string,
): Promise<string[]> {
	const rows = await db
		.delete(searchTurn)
		.where(
			eq(
				searchTurn.rootTurnId,
				db
					.select({ root: searchTurn.rootTurnId })
					.from(searchTurn)
					.where(turnOf(owner, turnId)),
			),
		)
		.returning({ id: searchTurn.id });
	return rows.map((one) => one.id);
}
