import "@tanstack/react-start/server-only";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";
import { DomainError } from "#/kernel/errors";
import { modulesCsv } from "#/kernel/modules";
import type { ProfileRange } from "#/kernel/visibility";
import { db, pool } from "#/platform/db";
import { enabledModules } from "#/platform/runtime/deployment";
import { CAN_OPERATE_POOL, isAdminSql, orgContains } from "./access";
import { READER_ROLE } from "./migrations";
import { ensureSchemaReady } from "./ready";

export type DbExecutor = Pick<typeof db, "execute" | "select">;

export type Scope = "all" | { account: string } | { chain: string };

export const chainScope = (rootTurnId: string | null): Scope =>
	rootTurnId === null ? "all" : { chain: rootTurnId };

const dialect = new PgDialect();

/** 审计回看历史访问时用：已停用模块里的人名仍须能解出。 */
const EVERY_MODULE = "*";

function declare(
	scope: Scope,
	modules: string = modulesCsv(enabledModules()),
): SQL[] {
	const who =
		scope === "all"
			? sql`'*'`
			: "account" in scope
				? sql`${scope.account}`
				: sql`coalesce((select owner_id from search_turn where id = ${scope.chain}), '')`;
	return [
		sql`select set_config('talent.scope', ${who}, true), set_config('talent.modules', ${modules}, true)`,
		sql.raw(`set local role ${READER_ROLE}`),
	];
}

export function asReader<T>(
	client: PoolClient,
	account: string,
	read: () => Promise<T>,
) {
	return inScope(client, { account }, read);
}

/** 在已有事务内临时切换读取范围，读完回到原来的身份与范围。 */
export async function inScope<T>(
	client: PoolClient,
	scope: Scope,
	read: () => Promise<T>,
) {
	await ensureSchemaReady();
	await client.query("savepoint corpus_reader");
	try {
		for (const statement of declare(scope)) {
			const q = dialect.sqlToQuery(statement);
			await client.query(q.sql, q.params);
		}
		return await read();
	} finally {
		// 回滚至 savepoint 以同时还原 role、talent.scope 与 talent.modules（包括读操作抛 SQL 异常的场景）。
		await client.query(
			"rollback to savepoint corpus_reader; release savepoint corpus_reader",
		);
	}
}

export function withReadSnapshot<T>(
	scope: Scope,
	read: (client: PoolClient) => Promise<T>,
): Promise<T> {
	return readSnapshot(declare(scope), read);
}

/** 全部范围、全部模块：仅供审计日志解出历史访问涉及的人名，其他入口一律按部署装配读取。 */
export function withAuditSnapshot<T>(
	read: (client: PoolClient) => Promise<T>,
): Promise<T> {
	return readSnapshot(declare("all", EVERY_MODULE), read);
}

async function readSnapshot<T>(
	declared: SQL[],
	read: (client: PoolClient) => Promise<T>,
): Promise<T> {
	await ensureSchemaReady();
	const client = await pool.connect();
	let discard = true;
	try {
		await client.query(
			"begin transaction isolation level repeatable read read only",
		);
		for (const statement of declared) {
			const { sql: text, params } = dialect.sqlToQuery(statement);
			await client.query(text, params);
		}
		const value = await read(client);
		await client.query("commit");
		discard = false;
		return value;
	} catch (error) {
		try {
			await client.query("rollback");
			discard = false;
		} catch {
			// 事务收尾失败的连接不能回池。
		}
		throw error;
	} finally {
		client.release(discard);
	}
}

export async function withCorpusSnapshot<T>(
	scope: Scope,
	read: (store: DbExecutor) => Promise<T>,
): Promise<T> {
	await ensureSchemaReady();
	return db.transaction(
		async (store) => {
			for (const statement of declare(scope)) await store.execute(statement);
			return read(store);
		},
		{ isolationLevel: "repeatable read" },
	);
}

export async function lockPoolOperator(c: PoolClient, user: string) {
	const allowed = await c.query<{
		admin: boolean;
	}>(
		`select (${isAdminSql("u")}) is true as admin from auth_user u where u.id = $1 and u.banned is not true and ${CAN_OPERATE_POOL} for share`,
		[user],
	);
	const actor = allowed.rows[0];
	if (!actor) throw new DomainError("需要外部人才库维护权限");
	return actor;
}

/** 指定组织可见时，组织须在账号数据范围内且确有在职员工归属其下。 */
export async function authorizedRange(
	c: PoolClient,
	user: string,
	range: ProfileRange,
) {
	const actor = await lockPoolOperator(c, user);
	if (range.visibility === "org") {
		const exists = await c.query(
			`select 1 from profile_source e, account_scope s where s.user_id=$2 and e.source_kind='hris' and
			${orgContains("$1", "e.org_path")} and ${orgContains("s.org_path", "$1")} limit 1`,
			[range.orgPath, user],
		);
		if (!exists.rowCount) throw new DomainError("请选择权限范围内的组织");
	}
	return actor;
}
