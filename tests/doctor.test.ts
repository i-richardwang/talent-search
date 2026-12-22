import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Check,
	type DatabaseFacts,
	diagnoseDatabase,
	doctorPassed,
	formatDoctorReport,
	type Probes,
	probeDatabase,
	probeFiles,
	runDoctor,
	type Section,
} from "../scripts/doctor";
import { setup } from "./fixture";

const BASE = {
	DATABASE_URL: "postgresql://synthetic:secret@127.0.0.1:55434/talent_demo",
	BETTER_AUTH_SECRET: "s".repeat(32),
	BETTER_AUTH_URL: "http://localhost:3100",
};

const ENDPOINTS = {
	LLM_BASE_URL: "http://llm.invalid/v1",
	LLM_MODEL: "synthetic-llm",
	EXTRACT_BASE_URL: "http://extract.invalid/v1",
	EXTRACT_MODEL: "synthetic-extract",
};

const READY: DatabaseFacts = {
	version: 170_011,
	label: "17.11",
	user: "talent",
	schema: "public",
	person: true,
	catalog: true,
	superuser: false,
	createRole: false,
	roles: [
		{ name: "talent_reader", exists: true, settable: true, admin: false },
		{ name: "talent_query", exists: true, settable: true, admin: false },
	],
	pending: [],
	mismatched: [],
	staleViews: [],
	unprotected: [],
	legacySpecs: false,
};

function probes(database: DatabaseFacts | Error = READY) {
	const calls = { database: [] as string[], files: [] as string[] };
	const fake: Probes = {
		async database(url) {
			calls.database.push(url);
			if (database instanceof Error) throw database;
			return database;
		},
		async files(dir) {
			calls.files.push(dir);
			return { kind: "dir", base: dir, writable: true };
		},
	};
	return { fake, calls };
}

async function doctor(
	env: Record<string, string>,
	database: DatabaseFacts | Error = READY,
) {
	const { fake, calls } = probes(database);
	const sections = await runDoctor(env, fake);
	return { sections, calls, report: formatDoctorReport(sections) };
}

const section = (sections: Section[], title: string) =>
	sections.find((one) => one.title === title)?.checks ?? [];
const line = (checks: Check[], label: string) =>
	checks.find((one) => one.label === label);
const levels = (sections: Section[], level: Check["level"]) =>
	sections.flatMap((one) =>
		one.checks.filter((c) => c.level === level).map((c) => c.label),
	);

test("纯净寻才只查搜索要用的，外部人才库的配置明确写着不用配、配了也不生效", async () => {
	const { sections, calls, report } = await doctor({
		...BASE,
		...ENDPOINTS,
		TALENT_EDITION: "search",
		TALENT_INSTANCE_NAME: "合成网约车",
		RESUME_BASE_URL: "http://resume.invalid/v1",
		COPILOT_MODEL: "synthetic-copilot",
	});
	assert.ok(doctorPassed(sections));
	assert.deepEqual(levels(sections, "warn"), []);
	assert.deepEqual(calls.files, [], "不启用外部人才库时不检查原件目录");
	assert.match(report, /通过 {2}形态：纯净寻才（search）/);
	assert.match(report, /实例：合成网约车/);
	assert.match(
		report,
		/外部人才库与跟进（pool）：未启用，无需配置 RESUME_\*、TALENT_FILES_DIR；已配置的 RESUME_BASE_URL 不会生效/,
	);
	assert.match(
		report,
		/站内 AI 助手（copilot）：未启用，已配置的 COPILOT_MODEL 不会生效/,
	);
	assert.doesNotMatch(report, /简历解析|原件目录|访问令牌|联系纪要/);
	assert.match(report, /结论：全部通过$/);
});

test("内部寻访与纯净寻才都不提醒外部人才库、AI 助手与令牌的配置", async () => {
	for (const edition of ["search", "sourcing"]) {
		const { sections, report } = await doctor({
			...BASE,
			TALENT_EDITION: edition,
		});
		assert.ok(doctorPassed(sections), edition);
		assert.deepEqual(levels(sections, "warn"), ["AI 搜索", "经历解析"]);
		assert.doesNotMatch(report, /RESUME_BASE_URL|COPILOT_\*|访问令牌/);
	}
});

test("完整工作台逐项核对简历解析、原件目录、AI 助手与令牌档位", async () => {
	const full = await doctor({
		...BASE,
		...ENDPOINTS,
		RESUME_BASE_URL: "http://resume.invalid/v1",
		RESUME_MODEL: "synthetic-resume",
		TALENT_FILES_DIR: "/srv/synthetic-files",
	});
	assert.ok(doctorPassed(full.sections));
	assert.deepEqual(levels(full.sections, "warn"), []);
	assert.equal(full.calls.files.length, 1);
	const modules = section(full.sections, "按模块");
	assert.deepEqual(
		modules.map((one) => [one.level, one.label]),
		[
			["ok", "简历解析"],
			["ok", "联系纪要整理"],
			["ok", "原件目录"],
			["ok", "站内 AI 助手（copilot）"],
			["info", "个人工作台 MCP（mcp）"],
		],
	);
	assert.match(
		line(modules, "个人工作台 MCP（mcp）")?.detail ?? "",
		/「仅查看」与「查看与维护」/,
	);

	const bare = await doctor({ ...BASE });
	assert.ok(doctorPassed(bare.sections), "缺模型端点只提醒，不算错误");
	assert.deepEqual(levels(bare.sections, "warn"), [
		"AI 搜索",
		"经历解析",
		"简历解析",
		"站内 AI 助手（copilot）",
	]);
	assert.match(
		bare.report,
		/站内 AI 助手（copilot）：已启用但没有可用的模型端点，页面不显示AI 助手入口/,
	);
	assert.match(bare.report, /上传的 PDF 简历要手工录入核对/);
});

test("纯净寻才加个人工作台 MCP 时，令牌只能签仅查看", async () => {
	const { sections } = await doctor({
		...BASE,
		TALENT_EDITION: "search",
		TALENT_MODULES: "+mcp",
	});
	assert.equal(
		line(section(sections, "部署装配"), "形态")?.detail,
		"自定义组合",
	);
	assert.match(
		line(section(sections, "按模块"), "个人工作台 MCP（mcp）")?.detail ?? "",
		/只能签「仅查看」/,
	);
});

test("联系纪要整理与 AI 助手共用端点；已退役的 TOUCH_* 配了也不读，并提醒删掉", async () => {
	const shared = await doctor({
		...BASE,
		COPILOT_BASE_URL: "http://copilot.invalid/v1",
		COPILOT_MODEL: "synthetic-copilot",
	});
	assert.match(shared.report, /联系纪要整理：与 AI 助手共用模型端点/);
	assert.ok(!levels(shared.sections, "warn").includes("联系纪要整理"));

	const { report, sections } = await doctor({
		...BASE,
		TOUCH_BASE_URL: "http://touch.invalid/v1",
		TOUCH_MODEL: "synthetic-touch",
	});
	assert.doesNotMatch(report, /synthetic-touch/);
	assert.match(report, /联系纪要整理：AI 助手没有开通，登记联系只用手动表单/);
	assert.match(
		report,
		/联系纪要整理：TOUCH_BASE_URL、TOUCH_MODEL 已不再使用：联系纪要整理改用 AI 助手的端点/,
	);
	assert.ok(levels(sections, "warn").includes("联系纪要整理"));
});

test("装配非法、缺密钥与令牌冲突都算错误，以非零码退出", async () => {
	const dag = await doctor({ ...BASE, TALENT_MODULES: "copilot" });
	assert.ok(!doctorPassed(dag.sections));
	assert.match(
		line(section(dag.sections, "部署装配"), "装配")?.detail ?? "",
		/至少需要启用/,
	);
	assert.equal(section(dag.sections, "按模块").length, 0);

	const { sections, calls } = await doctor({
		BETTER_AUTH_SECRET: "short",
		BETTER_AUTH_URL: "http://localhost:3100/app",
		DERIVE_MODE: "external",
		DERIVE_TOKEN: "same-token",
		REVIEW_JUDGE: "external",
		REVIEW_TOKEN: "same-token",
	});
	assert.deepEqual(calls.database, [], "没有可用的连接串时不连库");
	assert.deepEqual(levels(sections, "fail"), [
		"数据库地址",
		"会话密钥",
		"访问地址",
		"经历解析",
		"技能词典整理",
	]);

	const tokens = await doctor({
		...BASE,
		DERIVE_MODE: "external",
		DERIVE_TOKEN: "derive-token",
		REVIEW_JUDGE: "external",
		REVIEW_TOKEN: "review-token",
		TALENT_EDITION: "search",
	});
	assert.ok(doctorPassed(tokens.sections));
	assert.match(tokens.report, /经历解析：由外部服务经 \/api\/derive 解析/);

	for (const [env, label] of [
		[{ TALENT_EDITION: "kiosk" }, "装配"],
		[{ DATABASE_URL: "mysql://synthetic/db" }, "数据库地址"],
		[{ REVIEW_JUDGE: "maybe" }, "技能词典整理"],
		[{ REVIEW_JUDGE: "model" }, "技能词典整理"],
		[{ DERIVE_MODE: "batch" }, "经历解析"],
		[{ TALENT_CATALOG_SCHEMA: "Bad-Name" }, "检索目录"],
	] satisfies [Record<string, string>, string][]) {
		const run = await doctor({ ...BASE, TALENT_EDITION: "search", ...env });
		assert.deepEqual(levels(run.sections, "fail"), [label], label);
	}
});

test("对外的 http 访问地址只提醒，连接串只显示主机与库名", async () => {
	const { sections, report } = await doctor({
		...BASE,
		TALENT_EDITION: "search",
		BETTER_AUTH_URL: "http://172.24.0.9:3100",
	});
	assert.ok(doctorPassed(sections));
	assert.match(report, /访问地址：http:\/\/172\.24\.0\.9:3100 不是本机地址/);
	assert.match(
		report,
		/数据库地址：postgresql:\/\/127\.0\.0\.1:55434\/talent_demo/,
	);
	assert.doesNotMatch(report, /synthetic:secret|s{32}/);
});

test("数据库版本、表结构、迁移与两个只读角色按实际状态给出处理办法", () => {
	const at = (facts: Partial<DatabaseFacts>) =>
		diagnoseDatabase({ ...READY, ...facts }).map((one) => [
			one.level,
			one.label,
			one.detail,
		]);
	assert.deepEqual(at({ version: 160_004, label: "16.4", roles: [] }), [
		["fail", "版本", "PostgreSQL 16.4，需要 17 或更高"],
	]);
	assert.match(String(at({ person: false })[1]), /先运行 bun run db:migrate/);
	assert.deepEqual(
		at({ person: false }).map(([, label]) => label),
		[
			"版本",
			"表结构",
			"talent_reader（页面与 AI 读取）",
			"talent_query（AI 筛选条件）",
		],
		"还没建表时只提示建表，不再重复报迁移与视图",
	);
	assert.match(String(at({ catalog: false })[1]), /检索目录视图/);
	assert.deepEqual(at({})[2], ["ok", "迁移", "全部迁移已执行"]);
	const pending = at({
		pending: ["0002_hot_path_indexes", "0003_next"],
		staleViews: ["catalog.experience"],
	});
	assert.deepEqual(pending[2], [
		"fail",
		"迁移",
		"数据库结构落后于代码：有 2 个迁移没有执行（0002_hot_path_indexes、0003_next），请运行 bun run db:migrate",
	]);
	assert.deepEqual(
		pending.map(([, label]) => label).filter((label) => label === "模块视图"),
		[],
		"迁移没跑完时视图对不上是必然的，不另报一条",
	);
	assert.deepEqual(at({ mismatched: ["0001_initial"] })[2], [
		"fail",
		"迁移",
		"已执行的迁移 0001_initial 与代码里的文件内容不一致。迁移文件执行后不能再改：请还原文件，要改结构另写一个新迁移",
	]);
	assert.equal(
		doctorPassed([
			{
				title: "数据库",
				checks: diagnoseDatabase({ ...READY, pending: ["0002_next"] }),
			},
		]),
		false,
	);
	assert.deepEqual(
		at({ staleViews: ["public.person_card", "catalog.person"] })[3],
		[
			"fail",
			"模块视图",
			"视图 public.person_card、catalog.person 缺少模块门控，请按 docs/DATABASE-UPGRADE.md 重建视图",
		],
	);
	assert.equal(
		doctorPassed([
			{
				title: "数据库",
				checks: diagnoseDatabase({
					...READY,
					staleViews: ["public.person_card"],
				}),
			},
		]),
		false,
	);
	assert.deepEqual(at({})[3], ["ok", "模块视图", "已包含按模块装配门控"]);
	assert.deepEqual(at({})[4], ["ok", "行级安全", "读取策略齐全"]);
	assert.deepEqual(at({ unprotected: ["employment.employment_scope"] })[4], [
		"fail",
		"行级安全",
		"读取策略 employment.employment_scope 缺失或没有条件，行级安全不完整：请按 migrations/ 里的定义恢复",
	]);

	assert.deepEqual(
		at({}).slice(5),
		[
			["ok", "talent_reader（页面与 AI 读取）", "已就绪"],
			["ok", "talent_query（AI 筛选条件）", "已就绪"],
		],
		"角色已就绪时，运行账号没有建角色权限也通过",
	);
	const missing = { exists: false, settable: false, admin: false };
	assert.deepEqual(
		at({
			roles: [
				{ name: "talent_reader", ...missing },
				{ name: "talent_query", exists: true, settable: false, admin: false },
			],
		}).slice(5),
		[
			[
				"fail",
				"talent_reader（页面与 AI 读取）",
				"不存在，且 talent 不能建角色：请换有建角色权限的账号运行 bun run db:migrate，或由管理员建好 talent_reader 并授权给 talent",
			],
			[
				"fail",
				"talent_query（AI 筛选条件）",
				"已存在但没有授权给 talent，请由管理员执行 grant talent_query to talent",
			],
		],
	);
	assert.deepEqual(
		at({
			createRole: true,
			roles: [
				{ name: "talent_reader", ...missing },
				{ name: "talent_query", exists: true, settable: false, admin: true },
			],
		})
			.slice(5)
			.map(([level, , detail]) => [level, detail]),
		[
			["fail", "不存在，请运行 bun run db:migrate"],
			["fail", "已存在但没有授权给 talent，请运行 bun run db:migrate"],
		],
		"应用运行时不再代建角色，缺了就要先跑迁移",
	);
	assert.deepEqual(diagnoseDatabase(new Error("connect ECONNREFUSED")), [
		{ level: "fail", label: "连接", detail: "connect ECONNREFUSED" },
	]);
});

test("原件目录：已有可写目录、待创建目录与被文件占住的路径", async () => {
	const dir = await mkdtemp(join(tmpdir(), "talent-test-doctor-files-"));
	try {
		const file = join(dir, "occupied");
		await writeFile(file, "");
		await mkdir(join(dir, "ready"));
		assert.deepEqual(await probeFiles(join(dir, "ready")), {
			kind: "dir",
			base: join(dir, "ready"),
			writable: true,
		});
		assert.deepEqual(await probeFiles(join(dir, "later", "deeper")), {
			kind: "missing",
			base: dir,
			writable: true,
		});
		assert.deepEqual(await probeFiles(file), {
			kind: "file",
			base: file,
			writable: false,
		});
		assert.deepEqual(await probeFiles(join(file, "inner")), {
			kind: "missing",
			base: file,
			writable: false,
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("命令行打印体检报告，有错误时以非零码退出", () => {
	const run = spawnSync(
		process.execPath,
		[
			"--no-env-file",
			fileURLToPath(new URL("../scripts/doctor.ts", import.meta.url)),
		],
		{
			encoding: "utf8",
			timeout: 10_000,
			env: {
				PATH: process.env.PATH ?? "",
				TALENT_EDITION: "search",
				BETTER_AUTH_SECRET: "s".repeat(32),
				BETTER_AUTH_URL: "http://localhost:3100",
			},
		},
	);
	assert.equal(run.status, 1, run.stderr);
	assert.match(run.stdout, /^人才搜索部署体检\n/);
	assert.match(run.stdout, /错误 {2}数据库地址：DATABASE_URL 未配置/);
	assert.match(run.stdout, /结论：有 1 项错误需要先处理/);
});

const teardown = await setup();
after(teardown);

test("连上测试库读出版本、表结构、迁移与角色状态", async () => {
	const url = process.env.DATABASE_URL;
	assert.ok(url);
	const facts = await probeDatabase(
		url,
		process.env.TALENT_CATALOG_SCHEMA ?? "catalog",
	);
	assert.ok(facts.version >= 170_000);
	assert.equal(facts.person, true);
	assert.equal(facts.catalog, true);
	assert.deepEqual(facts.pending, []);
	assert.deepEqual(facts.mismatched, []);
	assert.deepEqual(facts.staleViews, []);
	assert.deepEqual(facts.unprotected, []);
	assert.deepEqual(
		facts.roles.map((role) => role.name),
		["talent_reader", "talent_query"],
	);
	assert.ok(
		doctorPassed([{ title: "数据库", checks: diagnoseDatabase(facts) }]),
	);
});

test("体检报告展示生效的单次核验时限和两层并发数", async () => {
	const { report } = await doctor({
		...BASE,
		...ENDPOINTS,
		LLM_ASSESS_TIMEOUT_MS: "123",
		LLM_VERIFY_CONCURRENCY: "3",
		LLM_ASSESS_CONCURRENCY: "9",
	});
	assert.match(
		report,
		/核验单次请求超时 123 毫秒，每次核验最多并发 3 次请求，整个进程最多 9 次/,
	);
});
