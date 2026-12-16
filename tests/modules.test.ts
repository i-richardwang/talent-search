import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { getViewConfig, PgDialect } from "drizzle-orm/pg-core";
import {
	CATALOG_VIEWS,
	MODULE_GATED_CATALOG_VIEWS,
	MODULE_GATED_PUBLIC_VIEWS,
} from "#/db/schema";
import {
	ABILITIES,
	ABILITY_OWNER,
	type Ability,
	abilitiesOf,
	canWriteWorkspace,
	deploymentAbilitiesOf,
	type PoolAccess,
	type TokenScope,
	tokenAbilitiesOf,
} from "#/lib/auth";
import {
	ALL_MODULES,
	type DeploymentConfig,
	deploymentSummary,
	EDITION_MANIFEST,
	EDITIONS,
	enabledModuleIds,
	MODULE_IDS,
	MODULE_MANIFEST,
	ModuleConfigError,
	modulesCsv,
	resolveDeployment,
} from "#/lib/modules";
import { pageTitle } from "#/routes/-lib/page-title";

const {
	assertModuleEnabled,
	deployment,
	enabledModules,
	moduleEnabled,
	withDeployment,
} = await import("#/lib/deployment.server");
const { actorOf } = await import("#/server/access");
const { bootDeployment } = await import("#/server/assembly");

const resolve = (env: Record<string, string | undefined>) =>
	resolveDeployment(env);
const rejects = (env: Record<string, string | undefined>, message: RegExp) =>
	assert.throws(
		() => resolve(env),
		(error) =>
			error instanceof ModuleConfigError && message.test(error.message),
	);

const CORE: Ability[] = [
	"term:review",
	"task:manage",
	"audit:read",
	"account:manage",
];
const granted = (abilities: Record<Ability, boolean>) =>
	ABILITIES.filter((ability) => abilities[ability]);

describe("部署装配解析", () => {
	test("不配置时是完整工作台，空形态名同样走默认", () => {
		for (const env of [{}, { TALENT_EDITION: "  " }])
			assert.deepEqual(resolve(env), {
				edition: "workbench",
				modules: ALL_MODULES,
				instanceName: null,
			});
	});

	test("三个预置形态各自的模块组合", () => {
		assert.deepEqual(
			Object.fromEntries(
				EDITIONS.map((edition) => [
					edition,
					enabledModuleIds(resolve({ TALENT_EDITION: edition }).modules),
				]),
			),
			{
				search: [],
				sourcing: ["sourcing"],
				workbench: ["sourcing", "pool", "copilot", "mcp"],
			},
		);
		for (const edition of EDITIONS)
			assert.equal(resolve({ TALENT_EDITION: edition }).edition, edition);
	});

	test("增减写法在形态上微调，结果不是预置组合时记为自定义", () => {
		const cases: [Record<string, string>, string, string[]][] = [
			[
				{ TALENT_EDITION: "workbench", TALENT_MODULES: "-mcp" },
				"custom",
				["sourcing", "pool", "copilot"],
			],
			[{ TALENT_EDITION: "search", TALENT_MODULES: "+mcp" }, "custom", ["mcp"]],
			[
				{ TALENT_EDITION: "sourcing", TALENT_MODULES: " +copilot , +mcp " },
				"custom",
				["sourcing", "copilot", "mcp"],
			],
			[
				{ TALENT_EDITION: "search", TALENT_MODULES: "+sourcing" },
				"sourcing",
				["sourcing"],
			],
			[{ TALENT_MODULES: "-copilot,-mcp" }, "custom", ["sourcing", "pool"]],
			[
				{ TALENT_EDITION: "workbench", TALENT_MODULES: "+mcp,+mcp" },
				"workbench",
				["sourcing", "pool", "copilot", "mcp"],
			],
		];
		for (const [env, edition, modules] of cases) {
			const config = resolve(env);
			assert.equal(config.edition, edition, JSON.stringify(env));
			assert.deepEqual(enabledModuleIds(config.modules), modules);
		}
	});

	test("显式清单直接列出启用的模块，只有 none 表示只保留搜索内核", () => {
		assert.deepEqual(resolve({ TALENT_MODULES: "none" }), {
			edition: "search",
			modules: EDITION_MANIFEST.search.modules,
			instanceName: null,
		});
		for (const raw of ["", "  "])
			assert.deepEqual(
				resolve({ TALENT_MODULES: raw }),
				resolve({}),
				"留空与没有设置相同",
			);
		assert.deepEqual(
			resolve({ TALENT_EDITION: "sourcing", TALENT_MODULES: " " }).modules,
			EDITION_MANIFEST.sourcing.modules,
		);
		const custom = resolve({ TALENT_MODULES: "sourcing,copilot" });
		assert.equal(custom.edition, "custom");
		assert.deepEqual(enabledModuleIds(custom.modules), ["sourcing", "copilot"]);
		assert.equal(resolve({ TALENT_MODULES: "sourcing" }).edition, "sourcing");
		assert.equal(
			resolve({ TALENT_MODULES: "mcp,copilot,pool,sourcing" }).edition,
			"workbench",
		);
	});

	test("实例名去掉首尾空白，最多 30 个字", () => {
		assert.equal(
			resolve({ TALENT_INSTANCE_NAME: "  网约车 " }).instanceName,
			"网约车",
		);
		assert.equal(resolve({ TALENT_INSTANCE_NAME: "  " }).instanceName, null);
		const longest = "寻".repeat(30);
		assert.equal(
			resolve({ TALENT_INSTANCE_NAME: longest }).instanceName,
			longest,
		);
		rejects({ TALENT_INSTANCE_NAME: `${longest}才` }, /最多 30 个字/);
	});

	test("非法配置启动即报错，并说明怎么改", () => {
		rejects({ TALENT_EDITION: "full" }, /TALENT_EDITION=full 不是预置形态/);
		rejects({ TALENT_EDITION: "Search" }, /不是预置形态/);
		rejects({ TALENT_MODULES: "sourcing,crm" }, /「crm」不是可选模块/);
		rejects({ TALENT_MODULES: "+crm" }, /「crm」不是可选模块/);
		rejects({ TALENT_MODULES: "+" }, /「」不是可选模块/);
		rejects({ TALENT_MODULES: "+mcp,sourcing" }, /不能混用增减写法/);
		rejects({ TALENT_MODULES: "+mcp,-mcp" }, /同时写了 \+mcp 和 -mcp/);
		rejects({ TALENT_MODULES: "none,sourcing" }, /none 表示只保留搜索内核/);
		rejects({ TALENT_MODULES: " , " }, /没有写任何模块.*写 none/);
		rejects(
			{ TALENT_EDITION: "workbench", TALENT_MODULES: "sourcing" },
			/已设置 TALENT_EDITION=workbench.*删掉 TALENT_EDITION/,
		);
		rejects(
			{ TALENT_EDITION: "search", TALENT_MODULES: "none" },
			/只能用增减写法/,
		);
	});

	test("整理助手至少要有清单或外部人才库之一", () => {
		assert.deepEqual(MODULE_MANIFEST.copilot.requiresAny, ["sourcing", "pool"]);
		for (const env of [
			{ TALENT_MODULES: "copilot" },
			{ TALENT_MODULES: "copilot,mcp" },
			{ TALENT_EDITION: "search", TALENT_MODULES: "+copilot" },
			{ TALENT_EDITION: "workbench", TALENT_MODULES: "-sourcing,-pool" },
		])
			rejects(env, /站内整理助手（copilot）至少需要启用.*或去掉 copilot/);
		for (const modules of ["pool,copilot", "sourcing,copilot"])
			assert.ok(resolve({ TALENT_MODULES: modules }).modules.copilot);
	});

	test("派生工具：可写能力、模块列表、页面标题", () => {
		const search = EDITION_MANIFEST.search.modules;
		assert.equal(canWriteWorkspace(deploymentAbilitiesOf(search)), false);
		assert.equal(
			canWriteWorkspace(deploymentAbilitiesOf({ ...search, mcp: true })),
			false,
		);
		assert.equal(
			canWriteWorkspace(deploymentAbilitiesOf({ ...search, pool: true })),
			true,
		);
		assert.equal(
			canWriteWorkspace(
				abilitiesOf(
					{ role: "user", poolAccess: "read" },
					{ ...search, pool: true },
				),
			),
			false,
		);
		assert.equal(
			canWriteWorkspace(
				deploymentAbilitiesOf(EDITION_MANIFEST.sourcing.modules),
			),
			true,
		);
		assert.equal(modulesCsv(search), "");
		assert.equal(modulesCsv(ALL_MODULES), "sourcing,pool,copilot,mcp");
		assert.equal(pageTitle(null), "人才搜索");
		assert.equal(pageTitle("网约车"), "人才搜索 · 网约车");
		assert.equal(
			pageTitle("网约车", "人员总库"),
			"人员总库 · 人才搜索 · 网约车",
		);
		assert.equal(
			pageTitle(null, "清单", "寻访清单"),
			"清单 · 寻访清单 · 人才搜索",
		);
	});
});

const ACCOUNTS: Record<
	"admin" | PoolAccess,
	{ role: string | null; poolAccess: PoolAccess }
> = {
	admin: { role: "admin", poolAccess: "none" },
	operate: { role: "user", poolAccess: "operate" },
	read: { role: "user", poolAccess: "read" },
	none: { role: null, poolAccess: "none" },
};

const DEPLOYMENTS = {
	search: resolveDeployment({ TALENT_EDITION: "search" }),
	sourcing: resolveDeployment({ TALENT_EDITION: "sourcing" }),
	workbench: resolveDeployment({ TALENT_EDITION: "workbench" }),
	"search+mcp": resolveDeployment({
		TALENT_EDITION: "search",
		TALENT_MODULES: "+mcp",
	}),
	"sourcing+copilot": resolveDeployment({
		TALENT_EDITION: "sourcing",
		TALENT_MODULES: "+copilot",
	}),
	"pool+copilot": resolveDeployment({
		TALENT_MODULES: "pool,copilot",
	}),
} satisfies Record<string, DeploymentConfig>;

const actor = (
	who: keyof typeof ACCOUNTS,
	auth: "session" | TokenScope,
	config: DeploymentConfig,
) =>
	actorOf(
		{ id: who, name: who, username: who, ...ACCOUNTS[who] },
		auth === "session"
			? { kind: "session" }
			: {
					kind: "token",
					tokenId: "synthetic",
					prefix: "ts_synth",
					scope: auth,
				},
		config.modules,
	);

describe("三层能力格", () => {
	test("每项能力都归属内核或某个模块，部署上限按归属模块开关", () => {
		assert.deepEqual(Object.keys(ABILITY_OWNER), [...ABILITIES]);
		for (const owner of Object.values(ABILITY_OWNER))
			assert.ok(owner === "core" || MODULE_IDS.includes(owner));
		assert.deepEqual(granted(deploymentAbilitiesOf(ALL_MODULES)), ABILITIES);
		assert.deepEqual(
			granted(deploymentAbilitiesOf(EDITION_MANIFEST.search.modules)),
			CORE,
		);
	});

	test("账号能力在各形态下逐项对照", () => {
		const expected: Record<
			keyof typeof DEPLOYMENTS,
			Record<keyof typeof ACCOUNTS, Ability[]>
		> = {
			search: { admin: CORE, operate: [], read: [], none: [] },
			sourcing: {
				admin: ["list:read", "list:write", "list:collaborate", ...CORE],
				operate: ["list:read", "list:write", "list:collaborate"],
				read: ["list:read", "list:write", "list:collaborate"],
				none: ["list:read", "list:write", "list:collaborate"],
			},
			workbench: {
				admin: [...ABILITIES],
				operate: [
					"pool:read",
					"pool:operate",
					"list:read",
					"list:write",
					"list:collaborate",
					"copilot:use",
					"token:manage",
				],
				read: [
					"pool:read",
					"list:read",
					"list:write",
					"copilot:use",
					"token:manage",
				],
				none: [
					"list:read",
					"list:write",
					"list:collaborate",
					"copilot:use",
					"token:manage",
				],
			},
			"search+mcp": {
				admin: ["token:manage", ...CORE],
				operate: ["token:manage"],
				read: ["token:manage"],
				none: ["token:manage"],
			},
			"sourcing+copilot": {
				admin: [
					"list:read",
					"list:write",
					"list:collaborate",
					"copilot:use",
					...CORE,
				],
				operate: ["list:read", "list:write", "list:collaborate", "copilot:use"],
				read: ["list:read", "list:write", "list:collaborate", "copilot:use"],
				none: ["list:read", "list:write", "list:collaborate", "copilot:use"],
			},
			"pool+copilot": {
				admin: ["pool:read", "pool:operate", "copilot:use", ...CORE],
				operate: ["pool:read", "pool:operate", "copilot:use"],
				read: ["pool:read"],
				none: [],
			},
		};
		for (const [name, config] of Object.entries(DEPLOYMENTS)) {
			const ceiling = deploymentAbilitiesOf(config.modules);
			for (const [who, account] of Object.entries(ACCOUNTS)) {
				const abilities = abilitiesOf(account, config.modules);
				assert.deepEqual(
					granted(abilities),
					expected[name as keyof typeof DEPLOYMENTS][
						who as keyof typeof ACCOUNTS
					],
					`${name} / ${who}`,
				);
				for (const ability of ABILITIES)
					assert.ok(
						!abilities[ability] || ceiling[ability],
						`${name} / ${who} 越过部署上限：${ability}`,
					);
				assert.deepEqual(
					actor(who as keyof typeof ACCOUNTS, "session", config).abilities,
					abilities,
				);
			}
		}
		assert.deepEqual(granted(abilitiesOf(null, ALL_MODULES)), []);
	});

	test("会话始终可写；令牌按档位收窄，管理与通道能力从不给令牌", () => {
		const workbench = DEPLOYMENTS.workbench;
		for (const config of Object.values(DEPLOYMENTS))
			assert.equal(actor("none", "session", config).canWrite, true);

		const read = actor("admin", "read", workbench);
		assert.equal(read.canWrite, false);
		assert.equal(read.admin, true);
		assert.deepEqual(granted(read.abilities), [
			"pool:read",
			"pool:operate",
			"list:read",
		]);
		const operate = actor("admin", "operate", workbench);
		assert.equal(operate.canWrite, true);
		assert.deepEqual(granted(operate.abilities), [
			"pool:read",
			"pool:operate",
			"list:read",
			"list:write",
			"list:collaborate",
		]);
		assert.deepEqual(granted(actor("read", "operate", workbench).abilities), [
			"pool:read",
			"list:read",
			"list:write",
		]);
	});

	test("令牌能力同样不越过部署上限，没有可写模块时维护档也只能看", () => {
		const searchMcp = DEPLOYMENTS["search+mcp"];
		for (const scope of ["read", "operate"] as const) {
			const token = actor("admin", scope, searchMcp);
			assert.deepEqual(granted(token.abilities), [], scope);
			assert.equal(token.canWrite, false, scope);
		}
		const sourcingMcp = resolveDeployment({
			TALENT_EDITION: "sourcing",
			TALENT_MODULES: "+mcp",
		});
		const operate = actor("read", "operate", sourcingMcp);
		assert.equal(operate.canWrite, true);
		assert.deepEqual(granted(operate.abilities), [
			"list:read",
			"list:write",
			"list:collaborate",
		]);
		assert.deepEqual(granted(actor("read", "read", sourcingMcp).abilities), [
			"list:read",
		]);
		const account = abilitiesOf(
			ACCOUNTS.admin,
			EDITION_MANIFEST.sourcing.modules,
		);
		assert.deepEqual(granted(tokenAbilitiesOf(account, "operate")), [
			"list:read",
			"list:write",
			"list:collaborate",
		]);
	});
});

describe("运行态装配", () => {
	test("没有包裹时读进程装配，测试进程不配置即为完整工作台", () => {
		assert.equal(deployment().edition, "workbench");
		assert.deepEqual(enabledModules(), ALL_MODULES);
		for (const id of MODULE_IDS) assert.equal(moduleEnabled(id), true);
		assert.doesNotThrow(() => assertModuleEnabled("pool"));
	});

	test("包裹内按指定形态生效，跨 await 与并发互不串扰", async () => {
		const seen = async (config: DeploymentConfig | "search" | "sourcing") =>
			withDeployment(config, async () => {
				const before = modulesCsv(enabledModules());
				await new Promise((resolve) => setTimeout(resolve, 5));
				await Promise.resolve();
				return [before, modulesCsv(enabledModules())];
			});
		const results = await Promise.all([
			seen("search"),
			seen("sourcing"),
			seen(DEPLOYMENTS["search+mcp"]),
			seen(DEPLOYMENTS.workbench),
		]);
		assert.deepEqual(results, [
			["", ""],
			["sourcing", "sourcing"],
			["mcp", "mcp"],
			["sourcing,pool,copilot,mcp", "sourcing,pool,copilot,mcp"],
		]);
		assert.equal(deployment().edition, "workbench");
	});

	test("嵌套包裹以内层为准，退出后恢复外层", () => {
		withDeployment("sourcing", () => {
			assert.equal(deployment().edition, "sourcing");
			withDeployment("search", () =>
				assert.equal(moduleEnabled("sourcing"), false),
			);
			assert.equal(moduleEnabled("sourcing"), true);
		});
	});

	test("模块守卫与默认 actor 都读当前装配", () => {
		withDeployment("search", () => {
			assert.throws(
				() => assertModuleEnabled("pool"),
				/当前版本没有开放「外部人才库与跟进」/,
			);
			const admin = actorOf(
				{
					id: "admin",
					name: "admin",
					username: "admin",
					role: "admin",
					poolAccess: "operate",
				},
				{ kind: "session" },
			);
			assert.deepEqual(granted(admin.abilities), CORE);
		});
	});

	test("拒绝依赖不全的装配", () => {
		assert.throws(
			() =>
				withDeployment(
					{
						edition: "custom",
						modules: {
							sourcing: false,
							pool: false,
							copilot: true,
							mcp: false,
						},
						instanceName: null,
					},
					() => undefined,
				),
			ModuleConfigError,
		);
	});

	test("装配摘要列出形态、实例与启用情况，启动时打印并返回进程装配", () => {
		assert.deepEqual(deploymentSummary(DEPLOYMENTS.workbench), [
			["形态", "寻访工作台（workbench）"],
			[
				"已启用",
				"寻访协作（sourcing）、外部人才库与跟进（pool）、站内整理助手（copilot）、个人工作台 MCP（mcp）",
			],
			["未启用", "无"],
		]);
		assert.deepEqual(
			deploymentSummary(
				resolveDeployment({
					TALENT_EDITION: "search",
					TALENT_MODULES: "+mcp",
					TALENT_INSTANCE_NAME: "网约车",
				}),
			),
			[
				["形态", "自定义组合"],
				["实例", "网约车"],
				["已启用", "个人工作台 MCP（mcp）"],
				[
					"未启用",
					"寻访协作（sourcing）、外部人才库与跟进（pool）、站内整理助手（copilot）",
				],
			],
		);

		const printed: unknown[] = [];
		const info = console.info;
		console.info = (...args: unknown[]) => printed.push(...args);
		try {
			assert.equal(bootDeployment().edition, "workbench");
		} finally {
			console.info = info;
		}
		assert.equal(printed.length, 1);
		assert.match(String(printed[0]), /^人才搜索部署装配\n形态：寻访工作台/);
	});

	test("数据库层不反向依赖服务层", () => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		const dbDir = join(root, "src/db");
		const hits: string[] = [];
		for (const entry of readdirSync(dbDir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
			const source = readFileSync(join(dbDir, entry.name), "utf8");
			if (source.includes("#/server/") || source.includes("../server/"))
				hits.push(entry.name);
		}
		assert.deepEqual(hits, []);
	});

	test("withAuditSnapshot 仅供快照定义与审计回看使用，其他业务代码不得绕开模块门控", () => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		const hits: string[] = [];
		const walk = (dir: string) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (/\.(?:ts|tsx)$/.test(entry.name)) {
					if (readFileSync(full, "utf8").includes("withAuditSnapshot"))
						hits.push(relative(root, full).replaceAll("\\", "/"));
				}
			}
		};
		walk(join(root, "src"));
		walk(join(root, "scripts"));
		assert.deepEqual(hits.sort(), [
			"src/db/snapshot.ts",
			"src/server/audit.ts",
		]);
	});

	test("全部目录视图与模块门控视图均有显式归属，且门控视图定义实际包含 talent.modules", () => {
		const dialect = new PgDialect();
		const coreCatalog = ["rating", "status", "scale"] as const;
		const actualCatalog = CATALOG_VIEWS.map((view) => getViewConfig(view).name);
		const gatedCatalogNames = MODULE_GATED_CATALOG_VIEWS.map(
			(view) => getViewConfig(view).name,
		);
		assert.deepEqual(
			[...actualCatalog].sort(),
			[...gatedCatalogNames, ...coreCatalog].sort(),
			"新增目录视图须明确归入 MODULE_GATED_CATALOG_VIEWS 或核心视图清单",
		);
		for (const view of [
			...MODULE_GATED_PUBLIC_VIEWS,
			...MODULE_GATED_CATALOG_VIEWS,
		]) {
			const config = getViewConfig(view);
			assert.ok(
				config.query,
				`${config.schema ?? "public"}.${config.name} 缺少查询定义`,
			);
			const { sql } = dialect.sqlToQuery(config.query);
			assert.match(
				sql,
				/talent\.modules/,
				`${config.schema ?? "public"}.${config.name} 必须包含 talent.modules 门控`,
			);
		}
	});

	test("全部顶层路由均已声明归属，壳组件按需懒加载助手与令牌弹窗", () => {
		const root = fileURLToPath(new URL("..", import.meta.url));
		const routesDir = join(root, "src/routes");
		const entries = readdirSync(routesDir)
			.filter((name) => name !== "__root.tsx" && !name.startsWith("-"))
			.sort();
		const routeOwner: Record<string, "core" | "sourcing" | "pool" | "api"> = {
			accounts: "core",
			api: "api",
			audit: "core",
			candidates: "pool",
			"candidates_.imports.$taskId": "pool",
			data: "core",
			"follow-ups": "pool",
			"index.tsx": "core",
			lists: "sourcing",
			login: "core",
			p: "core",
			s: "core",
			tasks: "core",
			terms: "core",
		};
		assert.deepEqual(
			entries,
			Object.keys(routeOwner).sort(),
			"新增顶层路由须明确归属 core 或某个可选模块并补齐路由守卫",
		);
		const shell = readFileSync(
			join(root, "src/routes/-components/app-shell.tsx"),
			"utf8",
		);
		assert.doesNotMatch(
			shell,
			/^import .*from "\.\/copilot-drawer"/m,
			"AppShell 须懒加载 CopilotDrawer，避免关闭助手时打入首屏包",
		);
		const menu = readFileSync(
			join(root, "src/routes/-components/account-menu.tsx"),
			"utf8",
		);
		assert.doesNotMatch(
			menu,
			/^import .*from "\.\/token-dialog"/m,
			"AccountMenu 须懒加载 TokenDialog，避免关闭 MCP 时打入首屏包",
		);
	});
});
