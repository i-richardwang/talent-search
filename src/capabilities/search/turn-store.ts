import "@tanstack/react-start/server-only";
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { DomainError } from "#/kernel/errors";
import { RUN_INTERRUPTED } from "#/kernel/run";
import { type AttemptFault, FAULT_COPY } from "#/kernel/search/attempt-fault";
import { activeConditions } from "#/kernel/search/compile";
import type { TurnNotes } from "#/kernel/search/intent";
import { keywordsOf } from "#/kernel/search/keywords";
import { labelsInSentence } from "#/kernel/search/query";
import {
	hasConditions,
	type QueryInput,
	type SearchSpec,
} from "#/kernel/search/spec";
import type { TraceStep } from "#/kernel/search/trace";
import type {
	RecentPage,
	RecentSearch,
	SearchMode,
	Turn,
} from "#/kernel/search/turn";
import { recordSearch } from "#/platform/audit/audit";
import { db } from "#/platform/db";
import {
	deleteRuns,
	finishRun,
	latestRun,
	RunConflict,
	type RunRow,
	startRun,
} from "#/platform/db/run";
import type { SearchTurn } from "#/platform/db/schema";
import { searchTurn } from "#/platform/db/schema";
import { compileCondition } from "./execute";

function newId() {
	return randomBytes(8).toString("base64url");
}

type Db = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

async function insertTurn(
	tx: Db,
	row: {
		owner: string;
		parent: SearchTurn | null;
		rawText: string | null;
		spec: SearchSpec | null;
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
			throw new DomainError("关键词搜索不收一句话的需求");
		if (!("conditions" in input.spec) || !keywordsOf(input.spec.conditions))
			throw new DomainError("关键词搜索只收关键词框里写得出的条件");
		return;
	}
	if (input.kind === "spec" && !hasConditions(input.spec))
		throw new DomainError("请至少保留一条搜索条件");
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
			throw new DomainError(
				`搜索条件「${c.label}」不能执行：${result.problem}`,
			);
	}
}

const COMPILE = "search_compile";

/** 理解这句话的运行与这一轮同一事务登记：有待理解的一轮就一定有运行，进度与没完成的原因都在它上面。 */
async function compileOf(tx: Db, turn: SearchTurn): Promise<RunRow | null> {
	if (turn.rawText === null) return null;
	return startRun(
		{ kind: COMPILE, subjectId: turn.id, ownerId: turn.ownerId },
		tx,
	);
}

/** 借链头行锁与唯一 parent_turn_id 保证查询链线性不分叉；返回的 compile 须在事务提交后再交给搜索智能体处理。 */
export async function createTurn(
	owner: string,
	input: QueryInput,
	from?: string,
): Promise<{ turnId: string; compile: RunRow | null }> {
	await admitWhere(input);
	const created = await db.transaction(async (tx) => {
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
			});
			return {
				turnId: head.id,
				compile: await compileOf(tx, head),
				replaced: [],
			};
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
		if (!root || !seen) throw new DomainError("要修改的查询记录不存在");
		const mode = modeOf(root.rawText);
		admit(mode, input);

		let tail: SearchTurn | null = await tailOf(tx, seen.rootTurnId);
		const replaced: string[] = [];
		if (tail.spec === null) {
			await tx.delete(searchTurn).where(eq(searchTurn.id, tail.id));
			replaced.push(tail.id);
			tail = tail.parentTurnId ? await getRow(tail.parentTurnId, tx) : null;
		}
		// 未理解轮只可能位于链尾；若用户正查看该轮，则以删除后的新链尾作为基线
		const base = seen.spec ? seen : tail;
		if (!base && spec) throw new DomainError("还没有可以修改的搜索条件");

		let parent = tail;
		if (text !== null && base && tail && base.id !== tail.id)
			parent = await insertTurn(tx, {
				owner,
				parent: tail,
				rawText: null,
				spec: base.spec,
			});
		const turn = await insertTurn(tx, {
			owner,
			parent,
			rawText: text,
			spec,
		});
		await deleteRuns(COMPILE, replaced, tx);
		return {
			turnId: turn.id,
			compile: await compileOf(tx, turn),
			replaced,
		};
	});
	return { turnId: created.turnId, compile: created.compile };
}

const unsettled = sql`(${searchTurn.rawText} is not null and ${searchTurn.spec} is null)`;

/** 每一轮最近的一次理解运行；租约过期的按中断算，读的时候不改库。 */
const latestCompile = sql`left join lateral (
	select r.id, r.status, r.error, r.created_at,
		(r.status = 'running' and r.lease_until < now()) as expired
	from run r where r.kind = ${COMPILE} and r.subject_id = ${searchTurn.id}
	order by r.created_at desc, r.id desc limit 1) c on true`;

const currentFault = sql<AttemptFault | null>`case
	when not ${unsettled} then null
	when c.id is null or c.expired then 'broken'
	when c.status = 'running' then null
	when c.status = 'stopped' then 'stopped'
	when c.status = 'failed' and c.error <> ${RUN_INTERRUPTED} then c.error
	else 'broken' end`;

/** 这句话还没理解完时读出这条记录；已理解完或已被修改取代时为 null。 */
export async function compilableTurn(
	turnId: string,
): Promise<SearchTurn | null> {
	const [row] = await db
		.select()
		.from(searchTurn)
		.where(and(eq(searchTurn.id, turnId), unsettled));
	return row ?? null;
}

export type Settled = { spec: SearchSpec; notes?: TurnNotes | null };

/** 理解完成：条件、说明与过程连同运行的结束状态一个事务写下；一轮只写一次，写下后不再改。 */
export function settleCompile(
	run: Pick<RunRow, "id" | "subjectId">,
	settled: Settled,
	trace: TraceStep[],
): Promise<boolean> {
	return finishRun(run.id, {
		status: "done",
		compact: true,
		payload: {},
		within: async (tx) => {
			const [row] = await tx
				.update(searchTurn)
				.set({ ...settled, trace })
				.where(and(eq(searchTurn.id, run.subjectId), unsettled))
				.returning({ id: searchTurn.id });
			if (!row) throw new Error("搜索已被取代");
		},
	});
}

/** 记下这次理解没有完成的原因，供页面提示与重试；已走过的步骤留在运行的事件里。 */
export function failCompile(
	run: Pick<RunRow, "id">,
	fault: AttemptFault,
): Promise<boolean> {
	return finishRun(
		run.id,
		fault === "stopped"
			? { status: "stopped", payload: { fault } }
			: { status: "failed", error: fault, payload: { fault } },
	);
}

/** 重新理解没完成的这一轮；正在理解或已经理解完时为 null。 */
export async function restartTurn(
	owner: string,
	turnId: string,
): Promise<RunRow | null> {
	try {
		return await db.transaction(async (tx) => {
			const [turn] = await tx
				.select()
				.from(searchTurn)
				.where(and(turnOf(owner, turnId), unsettled))
				.for("update");
			return turn ? compileOf(tx, turn) : null;
		});
	} catch (error) {
		if (error instanceof RunConflict) return null;
		throw error;
	}
}

export type CompileState =
	| { settled: true }
	| { settled: false; run: RunRow | null };

/** 本人这一轮的理解进行到哪了：订阅进度与停止都先看它。别人的搜索为 null。 */
export async function compileState(
	owner: string,
	turnId: string,
): Promise<CompileState | null> {
	const [turn] = await db
		.select({ pending: sql<boolean>`${unsettled}` })
		.from(searchTurn)
		.where(turnOf(owner, turnId));
	if (!turn) return null;
	if (!turn.pending) return { settled: true };
	return { settled: false, run: await latestRun(COMPILE, turnId) };
}

/** 运行记下的结束原因换成页面上的说法。 */
export function compileFault(error: string | null): AttemptFault {
	return error && error !== RUN_INTERRUPTED && error in FAULT_COPY
		? (error as AttemptFault)
		: "broken";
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
			${searchTurn.spec}, ${searchTurn.notes},
			case when ${unsettled} then coalesce((
				select jsonb_agg(e.payload order by e.seq) from run_event e
				where e.run_id = c.id and e.type = 'step'), '[]'::jsonb)
				else ${searchTurn.trace} end as trace,
			(extract(epoch from c.created_at) * 1000)::float8 as started_at,
			${currentFault} as fault,
			not ${unsettled} as settled,
			(extract(epoch from ${searchTurn.createdAt}) * 1000)::float8 as at
		from line join ${searchTurn} using (id) ${latestCompile} order by line.depth`);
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

const RECENT_PAGE_MAX = 50;

function recentCursor(raw: unknown): [string, string] | null {
	if (raw == null) return null;
	if (typeof raw !== "string" || raw.length > 160)
		throw new DomainError("搜索记录游标无效");
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new DomainError("搜索记录游标无效");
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
		throw new DomainError("搜索记录游标无效");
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
				select ${searchTurn.id} as "turnId", ${searchTurn.rootTurnId} as "rootTurnId",
					coalesce(${searchTurn.spec}, parent.spec) as spec, root.raw_text as title,
					case when not ${unsettled} then null
						when ${currentFault} is not null then 'failed' else 'working' end as status,
					extract(epoch from now() - ${searchTurn.createdAt})::int as "ageSeconds",
					to_char(${searchTurn.createdAt}, 'YYYY-MM-DD HH24:MI') as at,
					to_char(${searchTurn.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || 'Z' as "cursorAt"
				from ${searchTurn}
					join search_turn root on root.id = ${searchTurn.rootTurnId}
					left join search_turn parent on parent.id = ${searchTurn.parentTurnId}
					${latestCompile}
				where ${searchTurn.ownerId} = ${owner} and not exists (
					select 1 from search_turn next where next.parent_turn_id = ${searchTurn.id})
				${cursor ? sql`and (${searchTurn.createdAt}, ${searchTurn.id}) < (${cursor[0]}::timestamptz, ${cursor[1]})` : sql``}
				order by ${searchTurn.createdAt} desc, ${searchTurn.id} desc limit ${limit + 1}`);
			const rows = result.rows.slice(0, limit);
			const last = rows.at(-1);
			return {
				total: found.rows[0]?.n ?? 0,
				rows: rows.map(({ cursorAt, ...row }) => ({
					...row,
					createdAt: cursorAt,
				})),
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
	return db.transaction(async (tx) => {
		const rows = await tx
			.delete(searchTurn)
			.where(
				eq(
					searchTurn.rootTurnId,
					tx
						.select({ root: searchTurn.rootTurnId })
						.from(searchTurn)
						.where(turnOf(owner, turnId)),
				),
			)
			.returning({ id: searchTurn.id });
		const ids = rows.map((one) => one.id);
		await deleteRuns(COMPILE, ids, tx);
		return ids;
	});
}
