import "@tanstack/react-start/server-only";
import { pool } from "#/platform/db";
import { catalogSchema } from "./catalog-schema";
import { checkSchemaReady, schemaReadyProblem } from "./migrations";

let ready: Promise<void> | null = null;

async function check(): Promise<void> {
	const client = await pool.connect();
	try {
		const { rows } = await client.query<{ schema: string | null }>(
			"select current_schema() as schema",
		);
		const schema = rows[0]?.schema;
		if (!schema) throw new Error("连接没有当前 schema");
		const problem = schemaReadyProblem(
			await checkSchemaReady(client, { schema, catalog: catalogSchema() }),
		);
		if (problem) throw new Error(problem);
	} finally {
		client.release();
	}
}

/**
 * 读取前核对库结构、门控视图与只读角色，每个进程只查一次，全程只读：
 * 线上进程不建角色、不授权、不改策略，这些都由 bun run db:migrate 完成。
 * 失败不缓存，补跑迁移或数据库恢复后下一次读取即可通过。
 */
export function ensureSchemaReady(): Promise<void> {
	ready ??= check().catch((error) => {
		ready = null;
		throw error;
	});
	return ready;
}
