import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
if ((child.status ?? 1) !== 0) process.exit(child.status ?? 1);

const piiEnv = {
	PATH: process.env.PATH ?? "",
	PYTHONDONTWRITEBYTECODE: "1",
	ORT_DISABLE_TELEMETRY: "1",
	HF_HUB_OFFLINE: "1",
	TOKENIZERS_PARALLELISM: "false",
};

function resolvePiiPython(): string | null {
	const explicit = process.env.TALENT_PII_DIR?.trim();
	const root = explicit || join(homedir(), ".cache", "talent-search", "pii");
	const venvPython = join(root, "venv", "bin", "python");
	if (existsSync(venvPython)) return venvPython;
	if (explicit)
		throw new Error(
			`TALENT_PII_DIR 已配置为 ${explicit}，但缺少 Python 虚拟环境 ${venvPython}`,
		);
	const probe = spawnSync(
		"python3",
		["-B", "-c", "import numpy, onnxruntime, tokenizers"],
		{ env: piiEnv, stdio: "ignore" },
	);
	return probe.status === 0 ? "python3" : null;
}

const piiPython = resolvePiiPython();
if (!piiPython) {
	console.warn(
		"[pii_worker_test] 未检测到本地 PII Python 运行环境（需运行 bun run pii:install 或在 python3 中安装 scripts/pii/requirements.txt），跳过 tests/pii_worker_test.py",
	);
	process.exit(0);
}

const pyTest = spawnSync(
	piiPython,
	["-B", "-m", "unittest", "tests/pii_worker_test.py"],
	{ env: piiEnv, stdio: "inherit" },
);
if (pyTest.error) throw pyTest.error;
process.exit(pyTest.status ?? 1);
