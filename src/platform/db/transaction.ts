import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { pool } from "#/platform/db";

/** 连接池与事务内的连接都能当它用。 */
export type Queryable = Pick<PoolClient, "query">;

export async function withTransaction<T>(
	work: (client: PoolClient) => Promise<T>,
): Promise<T> {
	const client = await pool.connect();
	let discard = true;
	try {
		await client.query("begin");
		try {
			const value = await work(client);
			await client.query("commit");
			return value;
		} catch (error) {
			await client.query("rollback").catch(() => {});
			throw error;
		}
	} finally {
		// 没能回到空闲状态的连接可能还留着半个事务，不回池。
		discard = client.getTransactionStatus() !== "I";
		client.release(discard);
	}
}
