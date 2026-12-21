import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { TOUCH_INTENTS } from "#/kernel/touch";
import {
	needsDemoSchema,
	parseDemoArgs,
	withDeploymentFlags,
} from "../scripts/demo/cli";
import {
	demoProcessEnv,
	demoTarget,
	loadDemoProfile,
} from "../scripts/demo/env";
import { catalogOf, tempSchema } from "../scripts/evaluation/schema-name";
import { OWNER, setup } from "./fixture";

test("演示护栏拒绝业务数据库、连接参数绕路与自定义数据源", () => {
	const env = (database: string) => ({
		DATABASE_URL: `postgresql://test@127.0.0.1/${database}`,
		TALENT_SOURCE: "csv-dir",
	});
	for (const name of [
		"talent_prod",
		"talent_20261201_pr32",
		"talent_contest",
		"talent_testimonial",
	])
		assert.throws(() => demoTarget(env(name)), /演示只允许库名/);
	for (const name of ["talent_demo", "sample", "talent_test_verify"])
		assert.equal(demoTarget(env(name)).database, name);
	assert.throws(
		() => demoTarget(env("talent_demo?dbname=talent_prod")),
		/DATABASE_URL/,
	);
	assert.throws(
		() =>
			demoTarget(env("talent_demo?options=-c%20search_path%3Dpublic"), true),
		/演示只允许库名/,
	);
	assert.throws(
		() =>
			demoTarget({
				...env("talent_demo"),
				TALENT_SOURCE: "/private/custom.ts",
			}),
		/合成样例/,
	);
	assert.throws(
		() =>
			demoTarget({
				...env("talent_demo"),
				TALENT_CSV_DIR: "/private/employee-data",
			}),
		/合成样例/,
	);
});

test("首次创建独立配置，只复制允许的设置和凭据，重跑保留原件", async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-test-demo-profile-"));
	try {
		const local = join(dir, ".env.local");
		const example = await readFile(
			new URL("../.env.example", import.meta.url),
			"utf8",
		);
		const modelConfig = [
			...example.matchAll(
				/^# ((?:LLM|TOUCH|COPILOT|EXTRACT|ALIGN|REVIEW_MODEL|EMBED|RESUME)[A-Z_]*?)=/gm,
			),
		]
			.map(([, key]) => `${key}=synthetic`)
			.filter((line) => !line.startsWith("RESUME_API_KEY="));
		const original = [
			"DATABASE_URL=postgresql://fake:pass%23word@127.0.0.1:55434/talent_prod?sslmode=disable",
			"TALENT_SOURCE=/private/example.ts",
			"TALENT_CSV_DIR=/private/employee-csv",
			"TALENT_FILES_DIR=/private/resumes",
			"BETTER_AUTH_SECRET=old-test-secret",
			"RESUME_API_KEY='fake#model\\key'",
			"REVIEW_JUDGE=external",
			"REVIEW_TOKEN=fake-private-token",
			"TALENT_EDITION=search",
			"TALENT_INSTANCE_NAME=合成业务实例",
			"LLM_TYPO=never-copy",
			...modelConfig,
		].join("\n");
		await writeFile(local, original, { mode: 0o600 });
		const [profile, concurrent] = await Promise.all([
			loadDemoProfile(dir),
			loadDemoProfile(dir),
		]);
		assert.deepEqual(concurrent, profile);
		assert.equal(
			profile.DATABASE_URL,
			"postgresql://fake:pass%23word@127.0.0.1:55434/talent_demo",
		);
		assert.equal(profile.TALENT_SOURCE, "csv-dir");
		assert.ok(!Object.hasOwn(profile, "TALENT_CSV_DIR"));
		assert.equal(profile.TALENT_FILES_DIR, ".talent-files-demo");
		assert.equal(profile.DERIVE_SCHEDULE_ENABLED, "false");
		assert.equal(profile.BETTER_AUTH_URL, "http://127.0.0.1:3101");
		assert.match(profile.BETTER_AUTH_SECRET, /^[A-Za-z0-9_-]{43}$/);
		assert.equal(profile.RESUME_API_KEY, "fake#model\\key");
		for (const line of modelConfig) {
			const key = line.split("=")[0];
			assert.ok(key);
			assert.equal(profile[key], "synthetic", key);
		}
		const path = join(dir, ".env.demo");
		if (process.platform !== "win32")
			assert.equal((await stat(path)).mode & 0o777, 0o600);
		const created = await readFile(path, "utf8");
		assert.doesNotMatch(
			created,
			/talent_prod|old-test-secret|\/private\/|REVIEW_JUDGE|REVIEW_TOKEN|TALENT_EDITION|TALENT_INSTANCE_NAME|LLM_TYPO/,
		);
		assert.equal(await readFile(local, "utf8"), original);
		await rm(local);
		assert.deepEqual(await loadDemoProfile(dir), profile);
		assert.equal(await readFile(path, "utf8"), created);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("演示配置拒绝未知项、重复项、无效地址与共享密钥或目录", async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-test-demo-config-"));
	try {
		const secret = "d".repeat(32);
		const localSecret = "l".repeat(32);
		const path = join(dir, ".env.demo");
		const write = (extra: string, demoSecret = secret) =>
			writeFile(
				path,
				`DATABASE_URL=postgres://fake@127.0.0.1/talent_demo\nBETTER_AUTH_SECRET=${demoSecret}\n${extra}\n`,
			);
		await writeFile(
			join(dir, ".env.local"),
			`BETTER_AUTH_SECRET=${localSecret}\nTALENT_FILES_DIR=normal`,
		);
		await mkdir(join(dir, "normal"));
		await symlink(join(dir, "normal"), join(dir, "alias"), "junction");
		for (const [extra, error] of [
			["TALENT_CSV_DIR=", /不支持 TALENT_CSV_DIR/],
			["LLM_READ_MXA=100", /不支持 LLM_READ_MXA/],
			["NODE_OPTIONS=--require=x", /不支持 NODE_OPTIONS/],
			["TALENT_SOURCE=/other", /合成样例/],
			["BETTER_AUTH_URL=http://localhost:3100", /127\.0\.0\.1:3101/],
			["DERIVE_SCHEDULE_ENABLED=yes", /true 或 false/],
			["TALENT_FILES_DIR=", /独立的 TALENT_FILES_DIR/],
			["TALENT_FILES_DIR=.talent-files", /常用原件目录/],
			["TALENT_FILES_DIR=./normal", /常用原件目录/],
			["TALENT_FILES_DIR=alias/inner", /常用原件目录/],
			["HTTPS_PROXY=one\nhttps_proxy=two", /重复配置 HTTPS_PROXY/],
			["LLM_MODEL", /单行 KEY=VALUE/],
			['LLM_MODEL="unfinished', /单行 KEY=VALUE/],
		] satisfies [string, RegExp][]) {
			await write(extra);
			await assert.rejects(loadDemoProfile(dir), error);
		}
		await write("", localSecret);
		await assert.rejects(loadDemoProfile(dir), /独立 BETTER_AUTH_SECRET/);
		await write("");
		await writeFile(
			join(dir, ".env.local"),
			"DATABASE_URL=postgres://different@localhost:5432/talent_demo",
		);
		await assert.rejects(loadDemoProfile(dir), /不同的数据库/);
		await writeFile(
			join(dir, ".env.local"),
			"BETTER_AUTH_URL=http://127.0.0.1:3100",
		);
		await assert.rejects(loadDemoProfile(dir), /共用 Cookie/);
		await rm(join(dir, ".env.local"));

		await write(
			"DERIVE_SCHEDULE_ENABLED=true\nTALENT_FILES_DIR=demo-originals\nhttps_proxy=http://proxy.test:80\nNODE_EXTRA_CA_CERTS=ca.pem\nREVIEW_JUDGE=off\nTALENT_EDITION=sourcing\nTALENT_MODULES=+mcp\nTALENT_INSTANCE_NAME=合成演示",
		);
		const profile = await loadDemoProfile(dir);
		assert.equal(profile.DERIVE_SCHEDULE_ENABLED, "true");
		assert.equal(profile.TALENT_FILES_DIR, "demo-originals");
		assert.equal(profile.BETTER_AUTH_URL, "http://127.0.0.1:3101");
		const system = {
			PATH: "path",
			ComSpec: "cmd.exe",
			PATHEXT: ".EXE",
			SystemDrive: "C:",
			SystemRoot: "windows",
			APPDATA: "app",
			LOCALAPPDATA: "local",
			http_proxy: "http://inherited.test",
			NO_PROXY: "localhost",
			SSL_CERT_FILE: "ca.crt",
		};
		const parent = {
			...system,
			https_proxy: "overridden",
			NODE_EXTRA_CA_CERTS: "overridden.pem",
			TEMP: undefined,
			TALENT_CSV_DIR: "private",
			LLM_API_KEY: "private",
			BETTER_AUTH_SECRET: "private",
			PGOPTIONS: "-c search_path=private",
			TALENT_EDITION: "search",
		};
		assert.deepEqual(demoProcessEnv(profile, parent), {
			...system,
			...profile,
		});
		assert.equal(profile.HTTPS_PROXY, "http://proxy.test:80");
		assert.equal(profile.NODE_EXTRA_CA_CERTS, "ca.pem");
		assert.equal(profile.REVIEW_JUDGE, "off");
		assert.deepEqual(
			[
				profile.TALENT_EDITION,
				profile.TALENT_MODULES,
				profile.TALENT_INSTANCE_NAME,
			],
			["sourcing", "+mcp", "合成演示"],
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

const cli = new URL("../scripts/demo/cli.ts", import.meta.url);

test("公开 CLI 只接受空参数、dev 或 reset", async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-test-demo-cli-"));
	try {
		const invoke = (...args: string[]) =>
			spawnSync(
				process.execPath,
				["--no-env-file", fileURLToPath(cli), ...args],
				{
					cwd: dir,
					encoding: "utf8",
					timeout: 5000,
				},
			);
		for (const args of [
			["version"],
			["dev", "extra"],
			["reset", "extra"],
			["dev", "--profile-loaded"],
			["--edition"],
			["dev", "--modules", "-mcp"],
			["reset", "--edition", "search"],
		]) {
			const run = invoke(...args);
			assert.equal(run.status, 1);
			assert.match(run.stderr, /用法/);
		}
		for (const args of [
			[],
			["dev"],
			["reset"],
			["--edition", "search"],
			["dev", "--edition=workbench", "--modules=-mcp", "--instance", "合成"],
		]) {
			const run = invoke(...args);
			assert.equal(run.status, 1);
			assert.match(run.stderr, /首次运行需要/);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("演示形态参数只用于 dev，指定形态或模块时整体替换配置里的这两项", () => {
	assert.deepEqual(parseDemoArgs([]), { command: "dev", flags: {} });
	assert.deepEqual(
		parseDemoArgs([
			"--edition",
			"search",
			"--modules=+mcp",
			"--instance=合成网约车",
		]),
		{
			command: "dev",
			flags: {
				TALENT_EDITION: "search",
				TALENT_MODULES: "+mcp",
				TALENT_INSTANCE_NAME: "合成网约车",
			},
		},
	);
	assert.deepEqual(parseDemoArgs(["reset"]), { command: "reset", flags: {} });
	for (const args of [
		["--edition"],
		["--color", "red"],
		["reset", "--instance", "合成"],
		["serve"],
	])
		assert.throws(() => parseDemoArgs(args), /用法/);

	const profile = {
		DATABASE_URL: "postgres://fake@127.0.0.1/talent_demo",
		TALENT_EDITION: "sourcing",
		TALENT_MODULES: "+mcp",
		TALENT_INSTANCE_NAME: "配置里的实例",
	};
	assert.deepEqual(withDeploymentFlags(profile, {}), profile);
	assert.deepEqual(
		withDeploymentFlags(profile, { TALENT_EDITION: "workbench" }),
		{
			DATABASE_URL: profile.DATABASE_URL,
			TALENT_INSTANCE_NAME: "配置里的实例",
			TALENT_EDITION: "workbench",
		},
	);
	assert.deepEqual(
		withDeploymentFlags(profile, {
			TALENT_MODULES: "none",
			TALENT_INSTANCE_NAME: "合成",
		}),
		{
			DATABASE_URL: profile.DATABASE_URL,
			TALENT_MODULES: "none",
			TALENT_INSTANCE_NAME: "合成",
		},
	);
});

test("演示装配不合法时在连库与启动服务之前退出", async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-test-demo-edition-"));
	try {
		await writeFile(
			join(dir, ".env.demo"),
			`DATABASE_URL=postgres://fake@127.0.0.1:1/talent_demo\nBETTER_AUTH_SECRET=${"d".repeat(32)}\n`,
		);
		for (const [args, error] of [
			[["--edition", "kiosk"], /TALENT_EDITION=kiosk 不是预置形态/],
			[
				["--edition", "search", "--modules=+copilot"],
				/至少需要启用寻访协作（sourcing）或外部人才库与跟进（pool）之一/,
			],
			[["--instance", "合".repeat(31)], /最多 30 个字/],
		] satisfies [string[], RegExp][]) {
			const run = spawnSync(
				process.execPath,
				["--no-env-file", fileURLToPath(cli), ...args],
				{ cwd: dir, encoding: "utf8", timeout: 5000 },
			);
			assert.equal(run.status, 1, run.stderr);
			assert.match(run.stderr, error);
			assert.doesNotMatch(run.stdout, /初始化数据库/);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("Vite 响应 SIGINT 和 SIGTERM 并关闭 HTTP 服务", {
	skip: process.platform === "win32",
	timeout: 25_000,
}, async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-test-demo-vite-"));
	try {
		const closed = join(dir, "closed");
		await writeFile(
			join(dir, "vite.config.mjs"),
			`
			import { writeFileSync } from "node:fs";
			export default { plugins: [{
				name: "test-close",
				configureServer(server) {
					server.httpServer.once("close", () => writeFileSync(${JSON.stringify(closed)}, "closed"));
				},
			}] };
		`,
		);
		for (const signal of ["SIGINT", "SIGTERM"] as const) {
			const worker = `
				const { serveDemo } = await import(${JSON.stringify(cli.href)});
				setInterval(() => {}, 60_000);
				await serveDemo(new URL("http://127.0.0.1:0"));
				process.exit();
			`;
			const launcher = `
				const { runBun } = await import(${JSON.stringify(cli.href)});
				await runBun(["--eval", ${JSON.stringify(worker)}], process.env);
			`;
			const child = spawn(
				process.execPath,
				["--no-env-file", "--eval", launcher],
				{
					cwd: dir,
					stdio: ["ignore", "pipe", "pipe"],
					timeout: 10_000,
					killSignal: "SIGKILL",
				},
			);
			const exited = once(child, "close");
			try {
				await new Promise<void>((resolve, reject) => {
					let output = "";
					child.stdout.on("data", (chunk) => {
						output += chunk.toString();
						if (output.includes("演示地址")) resolve();
					});
					child.stderr.on("data", (chunk) => {
						output += chunk.toString();
					});
					child.once("error", reject);
					child.once("close", () => reject(new Error(output)));
				});
				assert.ok(child.kill(signal));
				assert.deepEqual(await exited, [0, null]);
				assert.equal(await readFile(closed, "utf8"), "closed");
				await rm(closed);
			} finally {
				if (child.exitCode === null && child.signalCode === null)
					child.kill("SIGKILL");
				await exited;
			}
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

const stop = await setup({ corpusWriter: true });
delete process.env.TALENT_CSV_DIR;
process.env.DERIVE_SCHEDULE_ENABLED = "false";
const filesDir = await mkdtemp(join(tmpdir(), "talent-test-demo-files-"));
process.env.TALENT_FILES_DIR = filesDir;
after(async () => {
	try {
		await stop();
	} finally {
		await rm(filesDir, { recursive: true, force: true });
	}
});

const { seedDemo } = await import("../scripts/demo/seed");
const { pool } = await import("#/platform/db");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { queryOfSpec } = await import("#/kernel/search/compile");
const { execute, compileCondition } = await import(
	"#/capabilities/search/execute"
);
const { personDetail } = await import("#/capabilities/people/data");
const { deriveStandard } = await import(
	"#/capabilities/corpus/derive-standard"
);
const { explainCondition } = await import("#/capabilities/search/explain");
const { pendingResumeResponse, resumeResponse } = await import(
	"#/capabilities/pool/resume-files"
);
const { peoplePage } = await import("#/capabilities/people/data");
const { homeLists, listBoard, listLists, personLists } = await import(
	"#/capabilities/sourcing/lists"
);
const { candidateTodos } = await import("#/capabilities/pool/candidates");
const { withDeployment } = await import("#/platform/runtime/deployment");
const { describeTerm, listTerms } = await import("#/capabilities/corpus/terms");
const { openResumePdf } = await import("#/capabilities/ingestion/pdf");

test("建表前核对实际 schema，已有其他对象时拒绝强制建表", async () => {
	const target = demoTarget(process.env, true);
	assert.equal(await needsDemoSchema(pool, target), false);
	const client = await pool.connect();
	const schema = tempSchema();
	try {
		await client.query("begin");
		await client.query(
			`create schema "${schema}"; set local search_path to "${schema}"`,
		);
		await assert.rejects(
			needsDemoSchema(client, target),
			/schema 与配置不一致/,
		);
		const fresh = { ...target, schema, catalog: catalogOf(schema) };
		assert.equal(await needsDemoSchema(client, fresh), true);
		await client.query(
			`create schema "${fresh.catalog}"; create view "${fresh.catalog}".existing as select 1`,
		);
		await assert.rejects(needsDemoSchema(client, fresh), /已有对象/);
	} finally {
		try {
			await client.query("rollback");
		} finally {
			client.release();
		}
	}
});

test("演示通过正式接口灌入临时 schema，可无副作用重跑，也可全量重置", {
	timeout: 45_000,
}, async () => {
	const options = { pdfMode: "stub", allowCurrentSchema: true } as const;
	await assert.rejects(
		seedDemo({ pdfMode: "stub", reset: false }),
		/演示只允许库名/,
	);
	assert.equal(
		demoTarget(process.env, true).schema.startsWith("talent_test_"),
		true,
	);
	await assert.rejects(
		seedDemo({ ...options, reset: false }),
		/已有数据或上次初始化未完成/,
	);
	await pool.query("delete from account_scope where user_id=$1", [OWNER]);
	await pool.query("delete from auth_user where id=$1", [OWNER]);
	// 按哪种形态启动演示，灌入的都是完整工作台的数据。
	const summary = await withDeployment("search", () =>
		seedDemo({ ...options, reset: false }),
	);
	assert.equal(summary?.employees, 29);
	assert.equal(summary?.candidates, 20);
	assert.equal(summary?.results.size, 9);
	assert.equal(await seedDemo({ ...options, reset: false }), null);

	const count = async () =>
		(
			await pool.query<{
				people: number;
				touches: number;
				turns: number;
				files: number;
				imports: number;
				lists: number;
				interviews: number;
				interviewRounds: number;
			}>(`select (select count(*)::int from person) as people,(select count(*)::int from person_touch) as touches,
		(select count(*)::int from search_turn) as turns,(select count(*)::int from resume_file) as files,
		(select count(*)::int from resume_import) as imports,(select count(*)::int from sourcing_list) as lists,
		(select count(*)::int from interview_process) as interviews,
		(select count(*)::int from interview_round) as "interviewRounds"`)
		).rows[0];
	const wanted = {
		people: 49,
		touches: 17,
		turns: 10,
		files: 21,
		imports: 25,
		lists: 9,
		interviews: 5,
		interviewRounds: 10,
	};
	assert.deepEqual(await count(), wanted);
	await pool.query(
		"insert into auth_user(id,name,email,username) values($1,'合成账号','owner@users.invalid','synthetic.owner')",
		[OWNER],
	);
	assert.equal(
		(
			await withDeployment("sourcing", () =>
				seedDemo({ ...options, reset: true }),
			)
		)?.candidates,
		20,
	);
	assert.deepEqual(await count(), wanted);
	assert.equal(
		(await pool.query("select from auth_user where id=$1", [OWNER])).rowCount,
		0,
	);

	const { rows: users } = await pool.query<{
		id: string;
		username: string;
		name: string;
		role: string;
		access: string;
	}>(
		"select id,username,name,role,external_pool_access as access from auth_user",
	);
	const user = (username: string) => {
		const found = users.find((u) => u.username === username);
		assert.ok(found, username);
		return found;
	};
	assert.equal(users.length, 4);
	assert.equal(user("admin").name, "admin");
	assert.equal(user("admin").role, "admin");
	const pub = "public:";
	const tech = "org:示例科技>技术中心";
	const product = "org:示例科技>产品中心";
	const expectations = [
		{
			username: "admin",
			people: 49,
			external: 20,
			ranges: [pub, tech, product],
			todos: { follow: 3, imports: 2 },
			access: "operate",
			lists: 4,
		},
		{
			username: "hrbp_recruiter",
			people: 40,
			external: 17,
			ranges: [pub, tech],
			todos: { follow: 2, imports: 1 },
			access: "operate",
			lists: 2,
		},
		{
			username: "biz_lead",
			people: 35,
			external: 17,
			ranges: [pub, tech],
			todos: null,
			access: "read",
			lists: 2,
		},
		{
			username: "coe_analyst",
			people: 29,
			external: 0,
			ranges: [],
			todos: null,
			access: "none",
			lists: 2,
		},
	];
	for (const expected of expectations) {
		const { id, access } = user(expected.username);
		assert.equal(access, expected.access);
		const scope = { account: id };
		const visible = await withReadSnapshot(
			scope,
			async (c) =>
				(
					await c.query<{ talent_type: string; touch_intent: string }>(
						"select talent_type,touch_intent from person_card",
					)
				).rows,
		);
		assert.equal(visible.length, expected.people, expected.username);
		assert.equal(
			visible.filter((p) => p.talent_type === "外部候选人").length,
			expected.external,
		);
		if (expected.username === "admin")
			assert.deepEqual(
				new Set(
					visible
						.filter((p) => p.talent_type === "外部候选人")
						.map((p) => p.touch_intent),
				),
				new Set([...TOUCH_INTENTS, "未触达", "已联系未明确"]),
			);
		const ranges = await withReadSnapshot(
			scope,
			async (c) =>
				(
					await c.query<{ range: string }>(
						"select distinct visibility || ':' || coalesce(org_path,'') as range from profile_source where source_kind<>'hris'",
					)
				).rows,
		);
		assert.deepEqual(
			new Set(ranges.map((r) => r.range)),
			new Set(expected.ranges),
			expected.username,
		);
		assert.deepEqual(await candidateTodos(id), expected.todos);
		assert.equal((await homeLists(id)).length, expected.lists);
	}
	const admin = user("admin").id;
	const recruiter = user("hrbp_recruiter").id;
	const biz = user("biz_lead").id;
	const coe = user("coe_analyst").id;
	const adminLists = await listLists(admin);
	assert.equal(
		adminLists.filter((item) => item.status === "archived").length,
		1,
	);
	const sharedList = adminLists.find(
		(item) => item.name === "IBG 算法核心岗位联合寻访",
	);
	assert.ok(sharedList);
	assert.equal(sharedList.visibility, "org");
	assert.equal(sharedList.orgPath, "示例科技>技术中心");
	assert.equal(sharedList.isOwner, false);
	const sharedBoard = await listBoard(admin, sharedList.id, { q: "" }, 1);
	assert.ok(sharedBoard);
	assert.equal(sharedBoard.list.members, 7);
	assert.deepEqual(
		sharedBoard.table.rows.map((row) => row.stage).sort(),
		[
			"待评估",
			"待评估",
			"跟进中",
			"跟进中",
			"已推荐",
			"已推荐",
			"暂不考虑",
		].sort(),
	);
	const recruiterShared = (await listLists(recruiter)).find(
		(item) => item.id === sharedList.id,
	);
	assert.equal(recruiterShared?.isOwner, true);
	const coeSharedBoard = await listBoard(
		coe,
		sharedList.id,
		{ q: "" },
		1,
		true,
	);
	assert.equal(coeSharedBoard?.list.isOwner, false);
	assert.equal(coeSharedBoard?.list.members, 2);
	assert.equal(coeSharedBoard?.externalMembers, 0);

	const { rows: persons } = await pool.query<{
		name: string;
		person_id: string;
	}>("select distinct name,person_id from profile_source");
	const person = (name: string) => {
		const found = persons.find((one) => one.name === name);
		assert.ok(found, name);
		return found.person_id;
	};
	const zhouId = person("周明远");
	const zhou = await personDetail({ account: admin }, zhouId);
	assert.ok(zhou);
	assert.equal(zhou.owner.id, admin);
	assert.equal(zhou.owner.name, "admin");
	const zhouAsRecruiter = await personDetail({ account: recruiter }, zhouId);
	assert.equal(zhouAsRecruiter?.owner.id, admin);
	assert.equal(zhouAsRecruiter?.owner.claim, "confirm");
	const guAsAdmin = await personDetail({ account: admin }, person("顾延林"));
	assert.equal(guAsAdmin?.owner.id, recruiter);
	assert.equal(guAsAdmin?.owner.claim, "direct");
	const fangAsRecruiter = await personDetail(
		{ account: recruiter },
		person("方叙白"),
	);
	assert.equal(fangAsRecruiter?.owner.id, null);
	assert.equal(fangAsRecruiter?.owner.claim, "direct");
	const externals = async (account: string) =>
		(await peoplePage({ account }, "", 1)).rows.filter(
			(row) => row.talentType === "外部候选人",
		).length;
	assert.ok((await externals(admin)) > 0);
	assert.equal(await externals(coe), 0);
	const rangeOf = (s: { visibility: string; org_path: string | null }) =>
		`${s.visibility}:${s.org_path ?? ""}`;
	assert.deepEqual(new Set(zhou.sources.map(rangeOf)), new Set([pub, tech]));
	const zhouTech = zhou.sources.filter((s) => rangeOf(s) === tech);
	assert.equal(zhouTech.length, 2);
	assert.deepEqual(
		zhouTech.map((s) => s.latest),
		[true, false],
	);
	assert.equal(
		(await resumeResponse(biz, zhouTech[0]?.id ?? "", false)).status,
		200,
	);
	assert.equal(
		(await resumeResponse(coe, zhouTech[0]?.id ?? "", false)).status,
		404,
	);
	const xu = await personDetail({ account: admin }, person("许知遥"));
	assert.equal(xu?.sources.filter((s) => rangeOf(s) === pub).length, 2);
	assert.equal(xu?.sources.filter((s) => rangeOf(s) === product).length, 1);
	const xuAsRecruiter = await personDetail(
		{ account: recruiter },
		person("许知遥"),
	);
	assert.deepEqual(
		xuAsRecruiter?.sources.map(rangeOf),
		[pub, pub],
		"看不到产品中心那份",
	);
	assert.equal(
		await personDetail({ account: recruiter }, person("宋闻溪")),
		null,
	);
	assert.equal(await personDetail({ account: coe }, zhouId), null);
	const fang = await personDetail({ account: admin }, person("方叙白"));
	assert.ok(fang);
	assert.equal(fang.person.recruitment, "校招");
	assert.deepEqual(
		fang.educations.map((ed) => [
			ed.educationLevel,
			ed.major,
			ed.graduationYear,
		]),
		[
			["博士", "计算机科学与技术", 2026],
			["本科", "软件工程", 2021],
		],
	);
	assert.deepEqual(
		new Set(fang.timeline.map((s) => s.experienceType)),
		new Set(["internship", "project"]),
	);
	assert.equal(fang.sources.length, 1);
	assert.equal(fang.sources[0]?.source_kind, "recruiting_batch");
	assert.equal(fang.sources[0]?.has_file, false);
	assert.equal(fang.interviews.length, 1);
	assert.equal(fang.interviews[0]?.outcome, "通过未入职");
	assert.equal(fang.interviews[0]?.outcomeReason, "HC冻结");
	assert.equal(fang.interviews[0]?.rounds.length, 3);
	assert.equal(
		(await resumeResponse(admin, fang.sources[0]?.id ?? "", false)).status,
		404,
	);
	const liang = await personDetail({ account: admin }, person("梁景行"));
	assert.ok(liang);
	assert.equal(liang.person.recentCompany, "星澜科技");
	assert.equal(liang.person.recentTitle, "高级推荐算法工程师");
	assert.deepEqual(
		new Set(liang.timeline.map((s) => s.experienceType)),
		new Set(["work", "project"]),
	);
	assert.equal(liang.interviews.length, 2);
	assert.deepEqual(
		liang.interviews.map((iv) => iv.outcome),
		["通过未入职", "未通过"],
	);
	const song = await personDetail({ account: admin }, person("宋明轩"));
	assert.equal(song?.interviews.length, 1);
	assert.ok(song?.interviews[0]?.rounds.some((r) => r.risks.length > 0));
	const ye = await personDetail({ account: admin }, person("叶知微"));
	assert.equal(ye?.interviews.length, 1);
	assert.equal(ye?.interviews[0]?.evaluationMissing, true);
	assert.equal(ye?.interviews[0]?.rounds.length, 0);
	await withReadSnapshot({ account: coe }, async (c) => {
		const { catalog } = demoTarget(process.env, true);
		assert.equal(
			(
				await c.query<{ n: number }>(
					`select count(*)::int as n from "${catalog}".interview`,
				)
			).rows[0]?.n,
			0,
		);
	});
	for (const [name, status] of [
		["周明远", "matched"],
		["杜启明", "candidate"],
		["戚博涵", "candidate"],
	]) {
		assert.equal(
			(await personLists(admin, person(name ?? ""))).matches.find(
				(m) => m.listName === "大模型与推荐算法 Tech Lead",
			)?.status,
			status,
		);
	}
	const employee = await personDetail({ account: admin }, "E1003");
	assert.ok(employee);
	assert.equal(employee.person.name, "何斯年");
	assert.equal(employee.person.touchIntent, "");
	assert.equal(employee.touches.length, 2);
	assert.ok(employee.touches.every((entry) => !entry.canEdit));
	await withReadSnapshot({ account: admin }, async (c) => {
		const { catalog } = demoTarget(process.env, true);
		assert.equal(
			(
				await c.query<{ touch_intent: string | null }>(
					`select touch_intent from "${catalog}".person where person_id=$1`,
					[employee.person.personId],
				)
			).rows[0]?.touch_intent,
			null,
		);
	});
	assert.ok(zhou.timeline.every((s) => s.seqInferredL1 === "技术"));
	const { extract, align } = await withReadSnapshot("all", deriveStandard);
	const { rows: underived } = await pool.query<{ n: number }>(
		`select count(*)::int as n from experience
		where person_id = $1 and (extract_version is distinct from $2 or align_version is distinct from $3)`,
		[zhouId, extract.version, align.version],
	);
	assert.equal(underived[0]?.n, 0);
	assert.ok(
		zhou.timeline.some((s) =>
			s.skills.some((skill) => skill.engagement === "主导"),
		),
	);
	const { rows: missingInternalRoles } = await pool.query<{ n: number }>(
		`select count(*)::int as n from experience e
		 where e.kind='internal' and not e.unemployed
		   and not exists (select 1 from experience_phrase ep where ep.experience_id=e.id and ep.route='role')`,
	);
	assert.equal(missingInternalRoles[0]?.n, 0);
	const excluded = await listTerms({ account: admin }, "", 1, true);
	assert.deepEqual(
		new Set(excluded.rows.map((row) => row.canonical)),
		new Set(["沟通能力", "抗压能力", "团队协作"]),
	);
	assert.ok(
		((await describeTerm({ account: admin }, "大数据"))?.children.length ?? 0) >
			0,
	);
	assert.equal(
		(await describeTerm({ account: admin }, "人力资源"))?.children.length,
		2,
	);
	const { rows: termConsistency } = await pool.query<{
		unjudged: number;
		orphans: number;
		aliases_in_use: number;
	}>(`select
		(select count(*)::int from term_in_use u left join term t on t.word=u.word
		 where t.word is null or t.reviewed_at is null) as unjudged,
		(select count(*)::int from term t left join term_in_use u on u.word=t.word
		 where u.word is null) as orphans,
		(select count(*)::int from term t join term_in_use u on u.word=t.word
		 where t.word<>t.canonical) as aliases_in_use`);
	assert.deepEqual(termConsistency[0], {
		unjudged: 0,
		orphans: 0,
		aliases_in_use: 4,
	});

	const { rows: pending } = await pool.query<{
		id: string;
		owner_id: string;
		status: string;
		draft: import("#/kernel/resume").Resume | null;
	}>(
		"select id,owner_id,status,draft from resume_import where status in ('review','failed')",
	);
	assert.equal(pending.length, 3);
	const overlap = pending.find(
		(r) => r.owner_id === admin && r.status === "review",
	);
	assert.equal(overlap?.draft?.contacts.phone, zhouTech[0]?.contacts.phone);
	assert.equal(
		pending.find((r) => r.owner_id === recruiter)?.draft?.experiences[0]?.end,
		"",
	);
	assert.equal(
		(await pendingResumeResponse(admin, overlap?.id ?? "")).status,
		200,
	);
	assert.equal(
		(await pendingResumeResponse(recruiter, overlap?.id ?? "")).status,
		404,
	);

	const { rows: turns } = await pool.query<{
		id: string;
		root_turn_id: string;
		spec: import("#/kernel/search/spec").SearchSpec;
		trace: import("#/kernel/search/trace").TraceStep[] | null;
	}>("select id,root_turn_id,spec,trace from search_turn");
	assert.equal(
		(await pool.query("select from audit_event where action='search'"))
			.rowCount,
		turns.length,
	);
	const expectedSearch = new Map([
		["demo-search-llm-2", ["周明远", "梁景行", "高砚秋"]],
		["demo-search-campus-ai", ["方叙白", "叶知微"]],
		["demo-search-interview-recall", ["方叙白", "梁景行"]],
		["demo-search-delivery", ["许知遥"]],
		["demo-search-overseas", ["余晨曦"]],
		["demo-search-spark", ["陆星舟"]],
		["demo-search-performance", ["高砚秋"]],
		["demo-search-cloud", ["唐亦辰"]],
	]);
	const isClear = (
		options: import("#/kernel/search/explain").Option[],
	): boolean =>
		options.every((option) =>
			option.rows.every(
				(row) =>
					row.kind === "fact" ||
					(row.kind === "nested" && isClear(row.options)),
			),
		);
	for (const turn of turns) {
		const query = queryOfSpec(turn.spec);
		for (const condition of query.conditions) {
			assert.ok((await compileCondition(condition)).ok, condition.label);
			assert.ok(
				isClear(
					(await explainCondition(condition, new Map([["perf", "绩效"]])))
						.options,
				),
				condition.label,
			);
		}
		const result = await execute(query, turn.root_turn_id);
		assert.ok(result.total > 0, turn.id);
		if (
			["demo-search-campus-ai", "demo-search-interview-recall"].includes(
				turn.id,
			)
		)
			assert.deepEqual(
				new Set(result.results.map((r) => r.person.name)),
				new Set(expectedSearch.get(turn.id)),
			);
		for (const name of expectedSearch.get(turn.id) ?? [])
			assert.ok(
				result.results.some((r) => r.person.name === name),
				`${turn.id} ${name}`,
			);
		if (turn.id === "demo-search-llm") {
			assert.ok(Array.isArray(turn.trace));
			assert.ok(
				result.order === "evidence" &&
					result.results.some((r) => r.verification.status === "fit"),
			);
		}
	}
	const hrbpAndRecruiting = await execute(
		{
			conditions: [
				{
					id: "recruiting",
					label: "做过招聘",
					mode: "must",
					from: "experience",
					where: "true",
					seek: { patterns: ["招聘"] },
				},
				{
					id: "hrbp",
					label: "做过 HRBP",
					mode: "must",
					from: "experience",
					where: "true",
					seek: { patterns: ["(?<![a-z])hrbp(?![a-z])"] },
				},
			],
		},
		null,
	);
	assert.deepEqual(
		hrbpAndRecruiting.results.map((r) => r.person.name),
		["叶淮"],
	);

	const { rows: originals } = await pool.query<{
		sha256: string;
		size_bytes: number;
	}>("select sha256,size_bytes from resume_file");
	for (const { sha256, size_bytes } of originals) {
		const bytes = await readFile(join(filesDir, sha256));
		assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
		assert.equal(bytes.length, size_bytes);
	}
	const first = originals[0];
	assert.ok(first);
	const pdf = await openResumePdf(await readFile(join(filesDir, first.sha256)));
	try {
		assert.equal(pdf.pageCount, 1);
		assert.match(await pdf.readPageText(1), /Synthetic demo resume/);
	} finally {
		await pdf.close();
	}
});
