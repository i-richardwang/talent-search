import "@tanstack/react-start/server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { positiveInt } from "#/kernel/env";
import * as schema from "./schema";

const rawUrl = process.env.DATABASE_URL;
if (!rawUrl) throw new Error("DATABASE_URL 未配置");
const url: string = rawUrl;

const ISOLATED_TEST_SCHEMA =
	/(?:^|\s)-c\s+search_path=talent_test_\d+_[0-9a-f]{8}(?:\s|$)/;

function unisolatedTestError(connectionString: string): Error | null {
	if (process.env.NODE_ENV !== "test") return null;
	const options =
		URL.parse(connectionString)?.searchParams.get("options") ?? "";
	if (ISOLATED_TEST_SCHEMA.test(options)) return null;
	return new Error(
		"测试进程禁止连接未隔离的数据库；须先建好临时 schema 并改写 DATABASE_URL，再动态导入服务端数据库模块",
	);
}

// 只在真正建连时熔断：纯单测照常静态加载本模块读元数据，但任何测试查询都落不到主库。
class GuardedPool extends Pool {
	override connect: Pool["connect"] = ((...args: unknown[]) => {
		const error = unisolatedTestError(url);
		if (error) {
			const callback = args[0];
			if (typeof callback === "function") {
				queueMicrotask(() => callback(error));
				return;
			}
			return Promise.reject(error);
		}
		return super.connect(...(args as []));
	}) as Pool["connect"];
}

export const pool: Pool = new GuardedPool({
	connectionString: url,
	max: positiveInt(process.env.PG_POOL_MAX, 20),
	idleTimeoutMillis: 30_000,
	connectionTimeoutMillis: 10_000,
});
// 空闲连接被数据库或网络断开时 pg 在连接池上抛 error 事件，没有监听者会让整个进程退出。
pool.on("error", (error) => console.error("数据库连接池空闲连接异常：", error));
export const db = drizzle({ client: pool, schema });
