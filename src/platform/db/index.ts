import "@tanstack/react-start/server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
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
		"测试进程禁止连接未隔离的数据库；须先执行 setup() 再动态导入服务端数据库模块",
	);
}

// 仅在实际建连时熔断，既不阻塞纯单测静态加载元数据，也杜绝任何测试查询落到主库 public。
class GuardedPool extends Pool {
	override connect: Pool["connect"] = ((...args: unknown[]) => {
		const error = unisolatedTestError(url);
		if (error) {
			const cb = args[0];
			if (typeof cb === "function") {
				queueMicrotask(() => cb(error));
				return;
			}
			return Promise.reject(error);
		}
		return super.connect(...(args as []));
	}) as Pool["connect"];
}

export const pool: Pool = new GuardedPool({ connectionString: url });
export const db = drizzle({ client: pool, schema });
