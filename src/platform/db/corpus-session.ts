import "@tanstack/react-start/server-only";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { db, pool } from "#/platform/db";
import type { DbExecutor } from "./snapshot";

export type CorpusClient = Pick<PoolClient, "query">;

// 语料写者会话级 advisory lock 键（ASCII "talent"）。
const CORPUS_LOCK = 0x74616c656e74n;
const RUN_LOCK = { derive: CORPUS_LOCK + 1n, review: CORPUS_LOCK + 2n };

export type CorpusWriter = {
	client: CorpusClient;
	outsideWriter: <T>(work: () => Promise<T>) => Promise<T>;
};

export type CorpusSession = CorpusWriter & {
	client: PoolClient;
	release: () => Promise<void>;
};

export async function corpusSessionOwners(
	store: DbExecutor = db,
): Promise<string[]> {
	const { rows } = await store.execute<{
		name: string;
	}>(sql`select distinct a.application_name as name from pg_locks l
		 join pg_stat_activity a on a.pid = l.pid
		 where l.locktype = 'advisory'
		   and l.objsubid = 1
		   and l.database = (select oid from pg_database where datname = current_database())
		   and ((l.classid::bigint << 32) | l.objid::bigint) in
		     (${String(CORPUS_LOCK)}::bigint, ${String(RUN_LOCK.derive)}::bigint, ${String(RUN_LOCK.review)}::bigint)
		   and l.granted`);
	return rows.map((row) => row.name);
}

async function reset(client: PoolClient): Promise<boolean> {
	if (client.getTransactionStatus() !== "I") return false;
	try {
		await client.query("select pg_advisory_unlock_all()");
		await client.query("discard temp");
		await client.query("reset application_name");
		return true;
	} catch {
		return false;
	}
}

export async function acquireCorpusSession(
	wait = false,
	kind?: "sync" | "derive" | "review",
	maxWaitMs?: number,
): Promise<CorpusSession | null> {
	const client = await pool.connect();
	let broken = false;
	const locks =
		kind === "derive" || kind === "review"
			? [RUN_LOCK[kind], CORPUS_LOCK]
			: [CORPUS_LOCK];
	try {
		if (maxWaitMs)
			await client.query("select set_config('lock_timeout',$1,false)", [
				String(maxWaitMs),
			]);
		for (const key of locks) {
			if (wait) await client.query(`select pg_advisory_lock(${key}::bigint)`);
			else {
				const { rows } = await client.query<{ locked: boolean }>(
					`select pg_try_advisory_lock(${key}::bigint) as locked`,
				);
				if (rows[0]?.locked) continue;
				await client.query("select pg_advisory_unlock_all()");
				client.release();
				return null;
			}
		}
		if (maxWaitMs) await client.query("reset lock_timeout");
	} catch (error) {
		// 加锁中途失败时可能已持有部分锁，直接销毁连接以释放未知会话状态。
		client.release(true);
		throw error;
	}
	async function writerLock(action: "lock" | "unlock") {
		try {
			await client.query(
				`select pg_advisory_${action}(${CORPUS_LOCK}::bigint)`,
			);
		} catch (error) {
			broken = true;
			throw error;
		}
	}
	return {
		client,
		outsideWriter: async (work) => {
			await writerLock("unlock");
			try {
				return await work();
			} finally {
				await writerLock("lock");
			}
		},
		// 异常或清理失败的连接直接销毁（不回池），确保 advisory lock 随之释放。
		release: async () => client.release(broken || !(await reset(client))),
	};
}

export async function withCorpusWrite<T>(
	work: (client: PoolClient) => Promise<T>,
) {
	const session = await acquireCorpusSession(true, undefined, 8000);
	if (!session) throw new Error("无法取得语料写入连接");
	try {
		return await work(session.client);
	} finally {
		await session.release();
	}
}
export async function inTransaction<T>(
	client: PoolClient,
	work: () => Promise<T>,
) {
	await client.query("begin");
	try {
		const value = await work();
		await client.query("commit");
		return value;
	} catch (error) {
		await client.query("rollback");
		throw error;
	}
}
export function corpusTransaction<T>(work: (client: PoolClient) => Promise<T>) {
	return withCorpusWrite((c) => inTransaction(c, () => work(c)));
}
