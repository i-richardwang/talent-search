import "@tanstack/react-start/server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { positiveInt } from "#/kernel/env";
import * as schema from "./schema";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 未配置");

export const pool = new Pool({
	connectionString: url,
	max: positiveInt(process.env.PG_POOL_MAX, 20),
	idleTimeoutMillis: 30_000,
	connectionTimeoutMillis: 10_000,
});
// 空闲连接被数据库或网络断开时 pg 在连接池上抛 error 事件，没有监听者会让整个进程退出。
pool.on("error", (error) => console.error("数据库连接池空闲连接异常：", error));
export const db = drizzle({ client: pool, schema });
