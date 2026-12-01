import { spawn } from "node:child_process";
import { Client } from "pg";
import { demoProcessEnv, demoTarget, loadDemoProfile } from "./env";
import { accounts, DEMO_PASSWORD } from "./scenarios";

type Command = "dev" | "reset";
const SIGNALS = ["SIGINT", "SIGTERM"] as const;

export async function runBun(args: string[], env: NodeJS.ProcessEnv) {
	const child = spawn(process.execPath, ["--no-env-file", ...args], {
		env,
		stdio: "inherit",
	});
	const forward = (signal: (typeof SIGNALS)[number]) => child.kill(signal);
	for (const signal of SIGNALS) process.on(signal, forward);
	try {
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("exit", (code, signal) =>
				code === 0
					? resolve()
					: reject(new Error(`演示子进程退出（${signal ?? code}）`)),
			);
		});
	} finally {
		for (const signal of SIGNALS) process.off(signal, forward);
	}
}

async function withConnection<T>(
	url: URL,
	run: (client: Client) => Promise<T>,
) {
	const client = new Client({
		connectionString: url.href,
		connectionTimeoutMillis: 5000,
	});
	try {
		await client.connect();
		return await run(client);
	} finally {
		await client.end();
	}
}

export async function needsDemoSchema(
	client: Pick<Client, "query">,
	target: ReturnType<typeof demoTarget>,
) {
	const { database, schema, catalog } = target;
	const {
		rows: [current],
	} = await client.query<{
		database: string;
		schemas: string[];
		initialized: boolean;
		occupied: boolean;
	}>(
		`select current_database() as database, current_schemas(false)::text[] as schemas,
		exists(select from pg_class r join pg_namespace s on s.oid=r.relnamespace
			where s.nspname=$1 and r.relname='person' and r.relkind in ('r','p')) as initialized,
		exists(select from pg_class r join pg_namespace s on s.oid=r.relnamespace
			where s.nspname in ($1,$2) and r.relkind in ('r','p','v','m','f','S')) as occupied`,
		[schema, catalog],
	);
	if (
		current?.database !== database ||
		current.schemas.length !== 1 ||
		current.schemas[0] !== schema
	)
		throw new Error("演示数据库连接或默认 schema 与配置不一致");
	if (current.initialized) return false;
	if (current.occupied)
		throw new Error(`${schema} 或 ${catalog} 已有对象，请为演示选择空数据库`);
	return true;
}

async function prepareDatabase() {
	const target = demoTarget(process.env);
	const { url, database } = target;
	const prepare = () =>
		withConnection(url, async (client) => {
			await client.query(
				"select pg_advisory_lock(hashtext('talent-search/demo-schema'))",
			);
			if (!(await needsDemoSchema(client, target))) return;
			console.log(`初始化数据库 ${database} 的表结构`);
			await runBun(
				["--bun", "drizzle-kit", "push", "--force"],
				demoProcessEnv({ DATABASE_URL: url.href }, process.env),
			);
		});
	try {
		await prepare();
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "3D000"))
			throw error;
		const maintenance = new URL(url);
		maintenance.pathname = "postgres";
		await withConnection(maintenance, async (c) => {
			try {
				await c.query(`create database "${database}"`);
			} catch (error) {
				if (
					!(error instanceof Error && "code" in error && error.code === "42P04")
				)
					throw error;
			}
		});
		await prepare();
	}
}

export async function serveDemo(origin: URL) {
	const { promise: stopping, resolve } = Promise.withResolvers<void>();
	const stop = () => {
		process.exitCode = 0;
		resolve();
	};
	for (const signal of SIGNALS) process.on(signal, stop);
	try {
		const { createServer } = await import("vite");
		const server = await createServer({
			envDir: false,
			server: {
				host: origin.hostname,
				port: Number(origin.port),
				strictPort: true,
			},
		});
		try {
			await server.listen();
			console.log(`演示地址 ${origin.origin}`);
			console.log(`四个演示账号的密码均为 ${DEMO_PASSWORD}`);
			for (const [username, { name }] of Object.entries(accounts))
				console.log(`  ${username}  ${name}`);
			await stopping;
		} finally {
			await server.close();
		}
	} finally {
		for (const signal of SIGNALS) process.off(signal, stop);
	}
}

export async function runDemo(command: Command) {
	await prepareDatabase();
	const { pool } = await import("#/db");
	try {
		const { seedDemo } = await import("./seed");
		const summary = await seedDemo({
			reset: command === "reset",
			pdfMode: "chrome",
			log: console.log,
		});
		if (summary) {
			console.log(
				`演示数据就绪，${summary.employees} 名合成员工，${summary.candidates} 名合成候选人。`,
			);
			console.log(`已验证 ${summary.results.size} 条预置搜索链。`);
		}
	} finally {
		await pool.end();
	}
	if (command === "dev")
		await serveDemo(new URL(process.env.BETTER_AUTH_URL ?? ""));
}

if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		const command = args[0] ?? "dev";
		if (args.length > 1 || (command !== "dev" && command !== "reset"))
			throw new Error(
				"用法：bun --no-env-file scripts/demo/cli.ts [dev|reset]",
			);
		const profile = await loadDemoProfile();
		// Vite 关闭后，应用的后台轮询和数据库连接随演示进程一起退出。
		const worker = `await (await import(${JSON.stringify(import.meta.url)})).runDemo(${JSON.stringify(command)}); process.exit();`;
		await runBun(["--eval", worker], demoProcessEnv(profile, process.env));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
