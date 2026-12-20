import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import {
	catalogOf,
	ownerOf,
	tempSchema,
} from "../scripts/evaluation/schema-name";

describe("测试临时 schema 的名字", () => {
	test("夹具起的名字和它的数据目录都认得出是哪个进程建的", () => {
		const schema = tempSchema();
		assert.equal(ownerOf(schema), process.pid);
		assert.equal(ownerOf(catalogOf(schema)), process.pid);
	});

	test("别的 schema 一概不认", () => {
		for (const name of [
			"public",
			"catalog",
			"pgboss",
			"talent_test",
			"talent_test_12_zzzzzzzz",
			"talent_test_abc_0123abcd",
			"my_talent_test_12_0123abcd",
			"talent_test_12_0123abcd_other",
		])
			assert.equal(ownerOf(name), null, name);
	});

	test("测试进程在未隔离连接上尝试建连或查询时立即熔断", () => {
		for (const expr of [
			'const { pool } = await import("#/platform/db"); await pool.connect();',
			'const { pool } = await import("#/platform/db"); await pool.query("select 1");',
		]) {
			const child = spawnSync(process.execPath, ["--no-env-file", "-e", expr], {
				env: {
					DATABASE_URL: "postgresql://talent:talent@127.0.0.1:5432/talent",
					NODE_ENV: "test",
					PATH: process.env.PATH ?? "",
				},
				encoding: "utf8",
			});
			assert.notEqual(child.status, 0);
			assert.match(child.stderr, /测试进程禁止连接未隔离的数据库/);
		}
	});
});
