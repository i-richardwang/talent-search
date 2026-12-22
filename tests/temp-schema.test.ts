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

	test("测试进程在没隔离的连接上建连或查询，立即被拦下", () => {
		for (const expr of [
			'const { pool } = await import("#/platform/db"); await pool.connect();',
			'const { pool } = await import("#/platform/db"); await pool.query("select 1");',
			'const { pool } = await import("#/platform/db"); await new Promise((resolve, reject) => pool.connect((error) => (error ? reject(error) : resolve(null))));',
		]) {
			const child = spawnSync(process.execPath, ["--no-env-file", "-e", expr], {
				env: {
					// 本机没人监听的端口：熔断失效时也连不到任何数据库。
					DATABASE_URL: "postgresql://talent:talent@127.0.0.1:1/talent",
					NODE_ENV: "test",
					PATH: process.env.PATH ?? "",
				},
				encoding: "utf8",
			});
			assert.notEqual(child.status, 0);
			assert.match(child.stderr, /测试进程禁止连接未隔离的数据库/);
		}
	});

	test("只有本套夹具起的临时 schema 才放行，别的 search_path 一概拦下", () => {
		const probe =
			'const { pool } = await import("#/platform/db"); await pool.connect().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(/未隔离/.test(error.message) ? 3 : 0); });';
		const run = (options: string | null) => {
			const url = new URL("postgresql://talent:talent@127.0.0.1:1/talent");
			if (options !== null) url.searchParams.set("options", options);
			return spawnSync(process.execPath, ["--no-env-file", "-e", probe], {
				env: {
					DATABASE_URL: url.toString(),
					NODE_ENV: "test",
					PATH: process.env.PATH ?? "",
				},
				encoding: "utf8",
			}).status;
		};
		// 放行的连接随后因地址不可达而失败，退出码 0 只说明没被熔断拦下。
		assert.equal(run(`-c search_path=${tempSchema()}`), 0);
		for (const options of [
			null,
			"-c search_path=public",
			"-c search_path=talent_test_12_zzzzzzzz",
			"-c search_path=talent_test_12_0123abcd,public",
			"-c search_path=public,talent_test_12_0123abcd",
		])
			assert.equal(run(options), 3, String(options));
	});
});
