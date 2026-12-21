import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { editionLabel, resolveDeployment } from "#/kernel/modules";
import {
	baselineSchema,
	checkSchemaReady,
	migrateSchema,
	readMigrations,
} from "#/platform/db/migrations";
import { demoProcessEnv, demoTarget, loadDemoProfile } from "./env";
import { accounts, DEMO_PASSWORD } from "./scenarios";

type Command = "dev" | "reset";
const SIGNALS = ["SIGINT", "SIGTERM"] as const;

const USAGE = `用法：bun run demo [dev] [--edition search|sourcing|workbench] [--modules +mcp,-copilot] [--instance 实例名]
      bun run demo reset
--modules 以 - 开头时写成 --modules=-mcp。演示数据总按完整工作台灌入，再按所选形态启动服务。`;

const DEPLOYMENT_FLAGS = {
	edition: "TALENT_EDITION",
	modules: "TALENT_MODULES",
	instance: "TALENT_INSTANCE_NAME",
} as const;
type DeploymentKey = (typeof DEPLOYMENT_FLAGS)[keyof typeof DEPLOYMENT_FLAGS];
export type DeploymentFlags = Partial<Record<DeploymentKey, string>>;

export function parseDemoArgs(args: string[]): {
	command: Command;
	flags: DeploymentFlags;
} {
	const { positionals, values } = parseDeploymentArgs(args);
	const command = positionals[0] ?? "dev";
	if (positionals.length > 1 || (command !== "dev" && command !== "reset"))
		throw new Error(USAGE);
	const flags: DeploymentFlags = {};
	for (const [flag, key] of Object.entries(DEPLOYMENT_FLAGS)) {
		const value = values[flag as keyof typeof DEPLOYMENT_FLAGS];
		if (value !== undefined) flags[key] = value;
	}
	if (command === "reset" && Object.keys(flags).length > 0)
		throw new Error(USAGE);
	return { command, flags };
}

function parseDeploymentArgs(args: string[]) {
	try {
		return parseArgs({
			args,
			allowPositionals: true,
			strict: true,
			options: {
				edition: { type: "string" },
				modules: { type: "string" },
				instance: { type: "string" },
			},
		});
	} catch {
		throw new Error(USAGE);
	}
}

/** 指定形态或模块时整体替换 .env.demo 里的这两项，免得配置里的增减写法悄悄改掉所选形态。 */
export function withDeploymentFlags(
	profile: Record<string, string>,
	flags: DeploymentFlags,
): Record<string, string> {
	const replaced =
		flags.TALENT_EDITION !== undefined || flags.TALENT_MODULES !== undefined
			? new Set(["TALENT_EDITION", "TALENT_MODULES"])
			: new Set<string>();
	return {
		...Object.fromEntries(
			Object.entries(profile).filter(([key]) => !replaced.has(key)),
		),
		...flags,
	};
}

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
			const fresh = await needsDemoSchema(client, target);
			const { pending } = await checkSchemaReady(client, target);
			if (pending.length === 0) return;
			console.log(`${fresh ? "初始化" : "升级"}数据库 ${database} 的表结构`);
			// 演示库只有合成数据：此前用 db:push 建的直接登记初始迁移再升级，不必手工处理。
			const pushed = !fresh && pending.length === readMigrations().length;
			await (pushed ? baselineSchema : migrateSchema)(client, target);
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
			const config = resolveDeployment(process.env);
			console.log(
				`演示地址 ${origin.origin}（${editionLabel(config.edition)}${config.instanceName ? ` · ${config.instanceName}` : ""}）`,
			);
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
	const { pool } = await import("#/platform/db");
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
		const { command, flags } = parseDemoArgs(process.argv.slice(2));
		const profile = withDeploymentFlags(await loadDemoProfile(), flags);
		// 准备数据库和启动 Vite 之前先校验装配，配错时立刻退出。
		resolveDeployment(profile);
		// Vite 关闭后，应用的后台轮询和数据库连接随演示进程一起退出。
		const worker = `await (await import(${JSON.stringify(import.meta.url)})).runDemo(${JSON.stringify(command)}); process.exit();`;
		await runBun(["--eval", worker], demoProcessEnv(profile, process.env));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
