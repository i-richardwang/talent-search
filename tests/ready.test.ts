import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { pool } = await import("#/platform/db");
const { ensureSchemaReady } = await import("#/platform/db/ready");

test("ensureSchemaReady：首次核验失败清除缓存，修复后无需重启即可自愈；冷启动并发共享单次探测", async () => {
	// 1. 临时删掉最新一条迁移记录，模拟数据库结构落后于代码
	const {
		rows: [latest],
	} = await pool.query<{ version: string; checksum: string }>(
		"select version, checksum from schema_migrations order by version desc limit 1",
	);
	assert.ok(latest, "测试库应已登记迁移记录");

	await pool.query("delete from schema_migrations where version = $1", [
		latest.version,
	]);

	await assert.rejects(
		ensureSchemaReady(),
		new RegExp(`有 1 个迁移没有执行（${latest.version}）`),
	);

	// 2. 补回迁移记录后，ready 缓存已清零；并发 5 次冷启动调用应共享同一次只读探测并全部成功
	await pool.query(
		"insert into schema_migrations (version, checksum) values ($1, $2)",
		[latest.version, latest.checksum],
	);

	let connects = 0;
	const originalConnect = pool.connect.bind(pool);
	pool.connect = ((...args: unknown[]) => {
		connects++;
		return originalConnect(...(args as []));
	}) as typeof pool.connect;

	try {
		await Promise.all(Array.from({ length: 5 }, () => ensureSchemaReady()));
		assert.equal(connects, 1, "并发冷启动应只发一次只读探测");

		// 已就绪后再次调用直接复用缓存，不再打库
		await ensureSchemaReady();
		assert.equal(connects, 1, "就绪后再次调用不应重复探测");
	} finally {
		pool.connect = originalConnect;
	}
});
