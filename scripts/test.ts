import { spawnSync } from "node:child_process";
import { Pool } from "pg";
import { ownerOf } from "./evaluation/schema-name";

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) throw new Error("测试需要在 .env.local 中配置 DATABASE_URL");

/** 通过 signal 0 检测进程是否存活；EPERM 说明进程存在但无权发信号。 */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

const pool = new Pool({ connectionString: databaseUrl });
try {
	const { rows } = await pool.query<{ nspname: string }>(
		"select nspname from pg_namespace",
	);
	for (const { nspname } of rows) {
		const owner = ownerOf(nspname);
		if (owner !== null && !alive(owner))
			await pool.query(`drop schema if exists "${nspname}" cascade`);
	}
} finally {
	await pool.end();
}

const child = spawnSync(
	process.execPath,
	[
		"--no-env-file",
		"test",
		"--preload",
		"./tests/design-system-sources.ts",
		"--parallel",
		"tests/",
	],
	{
		env: {
			DATABASE_URL: databaseUrl,
			NODE_ENV: "test",
			TALENT_SOURCE: "csv-dir",
			TALENT_CSV_DIR: "src/capabilities/corpus/sources/sample",
			PATH: process.env.PATH ?? "",
		},
		stdio: "inherit",
	},
);

if (child.error) throw child.error;
process.exit(child.status ?? 1);
