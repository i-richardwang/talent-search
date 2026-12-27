import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { is, SQL, sql } from "drizzle-orm";
import {
	getTableConfig,
	getViewConfig,
	type Index,
	type IndexedColumn,
	PgTable,
	PgView,
} from "drizzle-orm/pg-core";
import { Client } from "pg";
import {
	baselineSchema,
	checkSchemaReady,
	migrateSchema,
	resolveMigrationsDir,
	schemaReadyProblem,
} from "#/platform/db/migrations";
import * as declared from "#/platform/db/schema";
import { isolatedDatabase } from "../scripts/evaluation/database";
import {
	base,
	createTempTarget,
	dialect,
	migration,
	migrations,
} from "./migrations-fixture";

const isolated = await isolatedDatabase(base);
const target = { schema: isolated.schema, catalog: isolated.catalog };
const owner = new Client({ connectionString: isolated.url });
await owner.connect();

// 应用连接池换成只有读取权限的角色：运行时哪怕发出一条建角色、授权或改策略的语句都会被数据库拒绝。
const runtime = new URL(isolated.url);
runtime.searchParams.set(
	"options",
	`${runtime.searchParams.get("options")} -c role=talent_reader`,
);
process.env.DATABASE_URL = runtime.toString();
process.env.TALENT_CATALOG_SCHEMA = isolated.catalog;
const { pool, db } = await import("#/platform/db");
const { withReadSnapshot } = await import("#/platform/db/snapshot");
const { restricted } = await import("#/platform/db/sandbox");

after(async () => {
	await pool.end();
	await owner.end();
	await isolated.close();
});

const EXPORTS: unknown[] = Object.values(declared);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));
const VIEWS = EXPORTS.filter((value): value is PgView => is(value, PgView));

/** 把 schema.ts 里声明的索引写成建索引的语句。 */
function indexStatement(table: string, { config }: Index): string {
	const columns = config.columns.map((column) => {
		if (is(column, SQL)) return `(${dialect.sqlToQuery(column).sql})`;
		const { name, indexConfig } = column as IndexedColumn;
		// 先后与空值的位置只有 btree 认
		const sorted =
			config.method === "btree"
				? [indexConfig.order, indexConfig.nulls && `nulls ${indexConfig.nulls}`]
				: [];
		return [`"${name}"`, indexConfig.opClass, ...sorted]
			.filter(Boolean)
			.join(" ");
	});
	return [
		`create ${config.unique ? "unique " : ""}index "${config.name}" on "${table}"`,
		`using ${config.method} (${columns.join(", ")})`,
		...(config.where ? [`where ${dialect.sqlToQuery(config.where).sql}`] : []),
	].join(" ");
}

async function names(query: string, params: unknown[] = []) {
	const { rows } = await owner.query<{ name: string }>(query, params);
	return rows.map((row) => row.name).sort();
}

describe("迁移目录跟着代码走，不看从哪里启动", () => {
	const root = resolve(import.meta.dirname, "..");
	const elsewhere = tmpdir();

	test("换个目录启动，照样读出全部迁移", () => {
		const module = join(root, "src/platform/db/migrations.ts");
		const printed = execFileSync(
			process.execPath,
			[
				"--no-env-file",
				"-e",
				`const { readMigrations } = await import(${JSON.stringify(module)});
				 console.log(JSON.stringify(readMigrations().map((one) => [one.version, one.checksum])));`,
			],
			{ cwd: elsewhere, encoding: "utf8" },
		);
		assert.deepEqual(
			JSON.parse(printed),
			migrations.map((one) => [one.version, one.checksum]),
		);
	});

	test("源码和构建产物都往上找得到；五级以内没有就用启动目录下的", () => {
		const release = mkdtempSync(join(elsewhere, "talent-release-"));
		try {
			const own = join(release, "migrations");
			cpSync(join(root, "migrations"), own, { recursive: true });
			const from = (path: string) =>
				resolveMigrationsDir(
					pathToFileURL(join(release, path)).toString(),
					elsewhere,
				);
			assert.equal(from("src/platform/db/migrations.ts"), own);
			assert.equal(from("dist/server/server.js"), own);
			assert.equal(from("dist/server/assets/migrations-x.js"), own);
			assert.equal(from("1/2/3/4/5/x.js"), own);
			const fallback = join(elsewhere, "migrations");
			assert.equal(from("1/2/3/4/5/6/x.js"), fallback);
			assert.equal(
				resolveMigrationsDir("https://x.invalid/a.js", elsewhere),
				fallback,
			);
			// 途中同名但不是迁移的目录不算
			mkdirSync(join(release, "dist/migrations"), { recursive: true });
			assert.equal(from("dist/server/server.js"), own);
		} finally {
			rmSync(release, { recursive: true });
		}
	});
});

/** 在事务里试一段改动，试完回滚。 */
async function rolledBack<T>(work: () => Promise<T>): Promise<T> {
	await owner.query("begin");
	try {
		return await work();
	} finally {
		await owner.query("rollback");
	}
}

describe("迁移引擎", () => {
	test("全部迁移已登记；重复执行不再做任何事，只读核对通过", async () => {
		assert.deepEqual(
			await names("select version as name from schema_migrations"),
			migrations.map((one) => one.version),
		);
		assert.deepEqual(await migrateSchema(owner, target), []);
		const report = await checkSchemaReady(owner, target);
		assert.deepEqual(report, {
			pending: [],
			mismatched: [],
			staleViews: [],
			unprotected: [],
			missingRoles: [],
			legacySpecs: false,
		});
		assert.equal(schemaReadyProblem(report), null);
	});

	test("已执行的迁移文件被改动：迁移与只读核对都明确报出是哪一个", async () => {
		const [initial, ...rest] = migrations;
		assert.ok(initial);
		const edited = [migration(initial.version, `${initial.sql}\n`), ...rest];
		await assert.rejects(
			migrateSchema(owner, { ...target, migrations: edited }),
			new RegExp(`已执行的迁移 ${initial.version} 与代码里的文件内容不一致`),
		);
		const report = await checkSchemaReady(owner, {
			...target,
			migrations: edited,
		});
		assert.deepEqual(report.mismatched, [initial.version]);
		assert.match(schemaReadyProblem(report) ?? "", /迁移文件执行后不能再改/);
	});

	test("有迁移没执行时只读核对指向 db:migrate；失败的迁移整体回滚、不登记", async () => {
		const next = [
			...migrations,
			migration(
				"9998_broken",
				"create table migration_probe (id int); select 1 / 0;",
			),
		];
		const report = await checkSchemaReady(owner, {
			...target,
			migrations: next,
		});
		assert.deepEqual(report.pending, ["9998_broken"]);
		assert.match(
			schemaReadyProblem(report) ?? "",
			/有 1 个迁移没有执行（9998_broken），请运行 bun run db:migrate/,
		);
		await assert.rejects(
			migrateSchema(owner, { ...target, migrations: next }),
			/迁移 9998_broken 执行失败：division by zero/,
		);
		assert.deepEqual(
			await names(
				"select relname as name from pg_class where relname = 'migration_probe'",
			),
			[],
		);
		assert.deepEqual(
			await names("select version as name from schema_migrations"),
			migrations.map((one) => one.version),
		);
	});

	test("序号排在已执行迁移之前的新文件不会被悄悄补跑", async () => {
		await assert.rejects(
			migrateSchema(owner, {
				...target,
				migrations: [migration("0000_late", "select 1"), ...migrations],
			}),
			/迁移 0000_late 排在已执行的 .+ 之前却没有执行过/,
		);
	});

	test("库里登记了代码还不认识的更新迁移，不算没就绪", async () => {
		const older = migrations.slice(0, 1);
		const report = await checkSchemaReady(owner, {
			...target,
			migrations: older,
		});
		assert.equal(schemaReadyProblem(report), null);
		assert.deepEqual(
			await migrateSchema(owner, { ...target, migrations: older }),
			[],
		);
	});
});

describe("schema.ts 与迁移建出的库逐项一致", () => {
	test("表：一张不多一张不少，列的类型与非空、约束名、索引名都对得上", async () => {
		assert.deepEqual(
			await names(
				`select relname as name from pg_class
				 where relnamespace = $1::regnamespace and relkind = 'r' and relname <> 'schema_migrations'`,
				[target.schema],
			),
			TABLES.map((table) => getTableConfig(table).name).sort(),
		);
		for (const table of TABLES) {
			const config = getTableConfig(table);
			const at = [`${target.schema}.${config.name}`];
			assert.deepEqual(
				await names(
					`select attname || ' ' || format_type(atttypid, atttypmod)
						|| case when attnotnull then ' not null' else '' end as name
					 from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped`,
					at,
				),
				config.columns
					.map(
						(column) =>
							`${column.name} ${column.getSQLType()}${column.notNull ? " not null" : ""}`,
					)
					.sort(),
				`${config.name} 的列`,
			);
			assert.deepEqual(
				await names(
					`select conname as name from pg_constraint
					 where conrelid = $1::regclass and contype in ('c', 'f', 'u')`,
					at,
				),
				[
					...config.checks.map((check) => check.name),
					...config.foreignKeys.map((key) => key.getName()),
					...config.uniqueConstraints.map((unique) => unique.getName()),
					...config.columns
						.filter((column) => column.isUnique)
						.map((column) => column.uniqueName),
				].sort(),
				`${config.name} 的约束`,
			);
			const indexes = `select i.relname || ': ' || pg_get_indexdef(i.oid) as name
				from pg_index x join pg_class i on i.oid = x.indexrelid
				where x.indrelid = $1::regclass
					and not exists (select from pg_constraint k where k.conindid = x.indexrelid)`;
			const migrated = await names(indexes, at);
			// 照 schema.ts 的声明重建一遍，由数据库自己把两边说成同一种写法再比
			const redeclared = await rolledBack(async () => {
				await owner.query(`set local search_path to "${target.schema}"`);
				for (const { config: one } of config.indexes)
					await owner.query(`drop index "${one.name}"`);
				for (const one of config.indexes)
					await owner.query(indexStatement(config.name, one));
				return names(indexes, at);
			});
			assert.deepEqual(migrated, redeclared, `${config.name} 的索引`);
		}
	});

	test("视图：列与 schema.ts 声明一致，定义与 schema.ts 里的查询等价", async () => {
		const located = VIEWS.map((view) => {
			const config = getViewConfig(view);
			return { config, schema: config.schema ? target.catalog : target.schema };
		});
		assert.deepEqual(
			await names(
				`select n.nspname || '.' || c.relname as name from pg_class c
				 join pg_namespace n on n.oid = c.relnamespace
				 where n.nspname = any($1::text[]) and c.relkind = 'v'`,
				[[target.schema, target.catalog]],
			),
			located.map(({ config, schema }) => `${schema}.${config.name}`).sort(),
		);
		for (const { config, schema } of located) {
			const at = `"${schema}"."${config.name}"`;
			assert.deepEqual(
				await names(
					"select attname as name from pg_attribute where attrelid = $1::regclass and attnum > 0",
					[at],
				),
				Object.values(config.selectedFields)
					.map((field) => (field as { name: string }).name)
					.sort(),
				`${at} 的列`,
			);
			assert.ok(config.query, `${at} 在 schema.ts 里没有定义`);
			const mirror = `"${schema}"."${config.name}__mirror"`;
			const invoker = config.with?.securityInvoker
				? " with (security_invoker = true)"
				: "";
			const { rows } = await rolledBack(async () => {
				await owner.query(
					`create view ${mirror}${invoker} as ${dialect.sqlToQuery(config.query as never).sql}`,
				);
				return owner.query<{ same: boolean }>(
					`select pg_get_viewdef($1::regclass) = pg_get_viewdef($2::regclass)
						and (select reloptions from pg_class where oid = $1::regclass)
							is not distinct from (select reloptions from pg_class where oid = $2::regclass) as same`,
					[at, mirror],
				);
			});
			assert.equal(
				rows[0]?.same,
				true,
				`${at} 的定义与 schema.ts 不一致：两边要一起改`,
			);
		}
	});

	test("行级安全：声明了读取策略的表都已开启，策略齐全、条件非空且与 schema.ts 等价", async () => {
		const withPolicies = TABLES.filter(
			(table) => getTableConfig(table).policies.length > 0,
		);
		const scoped = declared.SCOPED_TABLES.map(
			(table) => getTableConfig(table).name,
		).sort();
		assert.deepEqual(
			withPolicies.map((table) => getTableConfig(table).name).sort(),
			scoped,
			"SCOPED_TABLES 须列全所有声明了读取策略的表",
		);
		assert.deepEqual(
			await names(
				`select relname as name from pg_class
				 where relnamespace = $1::regnamespace and relkind = 'r' and relrowsecurity`,
				[target.schema],
			),
			scoped,
		);
		for (const table of declared.SCOPED_TABLES) {
			const { name, policies } = getTableConfig(table);
			const at = `"${target.schema}"."${name}"`;
			const { rows: installed } = await owner.query<{
				name: string;
				using: string | null;
				command: string;
				roles: string;
			}>(
				`select polname as name, pg_get_expr(polqual, polrelid) as using,
					polcmd as command, polroles::text as roles
				 from pg_policy where polrelid = $1::regclass order by polname`,
				[at],
			);
			assert.deepEqual(
				installed.map((policy) => policy.name),
				policies.map((policy) => policy.name).sort(),
				`${name} 的读取策略`,
			);
			for (const policy of policies) {
				const real = installed.find((one) => one.name === policy.name);
				assert.ok(real?.using, `${policy.name} 没有条件`);
				// 只管 select、面向所有角色：属主写入不受限，读取一律过条件。
				assert.deepEqual([real.command, real.roles], ["r", "{0}"]);
				assert.ok(policy.using, `${policy.name} 在 schema.ts 里没有条件`);
				const using = dialect.sqlToQuery(policy.using).sql;
				const { rows } = await rolledBack(async () => {
					await owner.query(
						`create policy "${policy.name}__mirror" on ${at} for select to public using (${using})`,
					);
					return owner.query<{ using: string }>(
						`select pg_get_expr(polqual, polrelid) as using from pg_policy
						 where polrelid = $1::regclass and polname = $2`,
						[at, `${policy.name}__mirror`],
					);
				});
				assert.equal(
					real.using,
					rows[0]?.using,
					`${policy.name} 的条件与 schema.ts 不一致：两边要一起改`,
				);
			}
		}
	});
});

describe("只读核对守住行级安全", () => {
	test("表被关掉行级安全、策略被删或条件被清空，都报出是哪张表的哪条策略", async () => {
		const report = await rolledBack(async () => {
			await owner.query(`
				alter table employment disable row level security;
				drop policy "profile_scope" on profile_source;
				drop policy "experience_in_scope" on experience;
				create policy "experience_in_scope" on experience for select to public;
			`);
			return checkSchemaReady(owner, target);
		});
		assert.deepEqual(report.unprotected.sort(), [
			"employment.employment_scope",
			"experience.experience_in_scope",
			"profile_source.profile_scope",
		]);
		assert.match(
			schemaReadyProblem(report) ?? "",
			/读取策略 .*employment\.employment_scope.* 缺失或没有条件，行级安全不完整/,
		);
	});
});

describe("应用运行时不执行任何结构变更", () => {
	/** 策略、schema 授权与默认权限三处任一被改，这里的行版本就会变。 */
	const fingerprint = async () =>
		(
			await owner.query<{ state: string }>(
				`select (select string_agg(p.oid::text || ':' || p.xmin::text, ',' order by p.oid)
						from pg_policy p join pg_class c on c.oid = p.polrelid
						where c.relnamespace = $1::regnamespace)
					|| '|' || (select string_agg(xmin::text || ':' || coalesce(nspacl::text, ''), ',' order by nspname)
						from pg_namespace where nspname = any($2::text[]))
					|| '|' || (select count(*) from pg_default_acl
						where defaclnamespace in ($1::regnamespace, $3::regnamespace))
					|| '|' || (select string_agg(oid::text || ':' || xmin::text, ',' order by oid)
						from pg_authid where rolname in ('talent_reader', 'talent_query')) as state`,
				[target.schema, [target.schema, target.catalog], target.catalog],
			)
		).rows[0]?.state;

	test("连接池的角色没有建角色权限，也不是表的属主", async () => {
		const { rows } = await pool.query<{
			role: string;
			privileged: boolean;
		}>(
			`select current_user as role, rolsuper or rolcreaterole as privileged
			 from pg_roles where rolname = current_user`,
		);
		assert.deepEqual(rows, [{ role: "talent_reader", privileged: false }]);
		for (const statement of [
			"create role talent_test_never",
			`alter policy "employment_scope" on employment using (true)`,
		])
			await assert.rejects(pool.query(statement), { code: "42501" }, statement);
	});

	test("按范围读取与受限查询在这样的角色下照常工作，前后库里的策略与授权原封不动", async () => {
		const before = await fingerprint();
		assert.ok(before);
		const people = await withReadSnapshot("all", async (client) => {
			const { rows } = await client.query<{ total: number }>(
				"select count(*)::int as total from person_card",
			);
			return rows[0]?.total;
		});
		assert.equal(people, 0);
		const experiences = await db.transaction((tx) =>
			restricted(tx, () =>
				tx.execute<{ total: number }>(
					sql`select count(*)::int as total from experience`,
				),
			),
		);
		assert.deepEqual(experiences.rows, [{ total: 0 }]);
		assert.equal(await fingerprint(), before);
	});
});

describe("给 db:push 建的存量库登记初始迁移", () => {
	const legacy = createTempTarget();
	const client = new Client({ connectionString: base });
	const [initial, ...later] = migrations;

	after(async () => {
		await client.query(
			`drop schema if exists "${legacy.catalog}", "${legacy.schema}" cascade`,
		);
		await client.end();
	});

	const ledger = `"${legacy.schema}".schema_migrations`;

	test("存量库：没有迁移记录，视图过期、读取策略没有条件，也没有新索引", async () => {
		assert.ok(initial);
		await client.connect();
		// 初始迁移就是 db:push 建出的结构；删掉迁移记录、弄旧视图与策略，得到升级前的样子。
		await migrateSchema(client, { ...legacy, migrations: [initial] });
		await client.query(`
			set search_path to "${legacy.schema}";
			drop table schema_migrations;
			alter policy "employment_scope" on employment using (true);
			drop view "${legacy.catalog}".touch;
			create view "${legacy.catalog}".touch as select person_id from person_touch;
			reset search_path;
		`);
		const report = await checkSchemaReady(client, legacy);
		assert.deepEqual(
			report.pending,
			migrations.map((one) => one.version),
		);
		await assert.rejects(
			migrateSchema(client, legacy),
			/还没有迁移记录：请运行 bun run db:migrate --baseline/,
		);
	});

	test("表结构与初始迁移对不上时逐项列出，什么都不登记", async () => {
		await client.query(
			`alter table "${legacy.schema}".term drop column reviewed_at`,
		);
		await assert.rejects(
			baselineSchema(client, legacy),
			/表结构与 0001_initial 不一致，没有登记：\n缺少 column term\.reviewed_at：timestamp with time zone/,
		);
		const { rows } = await client.query<{ ledger: string | null }>(
			"select to_regclass($1)::text as ledger",
			[ledger],
		);
		assert.equal(rows[0]?.ledger, null);
		await client.query(
			`alter table "${legacy.schema}".term add column reviewed_at timestamptz`,
		);
	});

	test("登记后表原样保留，视图与读取策略按迁移重建，后续迁移照常执行", async () => {
		await client.query(
			`insert into "${legacy.schema}".term (word, canonical) values ('合成词', '合成词')`,
		);
		assert.deepEqual(
			await baselineSchema(client, legacy),
			later.map((one) => one.version),
		);
		assert.equal(
			schemaReadyProblem(await checkSchemaReady(client, legacy)),
			null,
		);
		const { rows } = await client.query<{
			words: number;
			policy: string;
			shadows: number;
		}>(
			`select (select count(*)::int from "${legacy.schema}".term) as words,
				(select pg_get_expr(polqual, polrelid) from pg_policy
					where polrelid = $1::regclass and polname = 'employment_scope') as policy,
				(select count(*)::int from pg_namespace where nspname like $2) as shadows`,
			[`"${legacy.schema}".employment`, `${legacy.schema}_baseline%`],
		);
		assert.equal(rows[0]?.words, 1);
		assert.match(rows[0]?.policy ?? "", /visible_source/);
		assert.equal(rows[0]?.shadows, 0);
		await assert.rejects(
			baselineSchema(client, legacy),
			/已有迁移记录，不需要 --baseline/,
		);
	});
});

describe("run_visible 严格私有范围", () => {
	test("copilot 与 resume_import 在 * 范围下不可见，仅本人且对应模块启用时可见", async () => {
		const userId = "run-rls-owner";
		await owner.query(
			`insert into auth_user (id, name, email, username, role)
			 values ($1, '合成私有运行', 'run-rls@users.invalid', 'run.rls', 'user')
			 on conflict (id) do nothing`,
			[userId],
		);
		await owner.query(
			`insert into run (id, kind, subject_id, owner_id, status, lease_until) values
				('rls-copilot', 'copilot', 's-rls', $1, 'running', now() + interval '1 minute'),
				('rls-import', 'resume_import', 'i-rls', $1, 'running', now() + interval '1 minute')
			 on conflict (id) do nothing`,
			[userId],
		);
		async function visible(scope: string, modules: string) {
			return db.transaction(async (tx) => {
				await tx.execute(
					sql`select set_config('talent.scope', ${scope}, true)`,
				);
				await tx.execute(
					sql`select set_config('talent.modules', ${modules}, true)`,
				);
				const { rows } = await tx.execute<{ id: string }>(
					sql`select id from run where id in ('rls-copilot', 'rls-import') order by id`,
				);
				return rows.map((r) => r.id);
			});
		}
		assert.deepEqual(await visible("*", "*"), []);
		assert.deepEqual(await visible(userId, "*"), ["rls-copilot", "rls-import"]);
		assert.deepEqual(await visible(userId, "pool"), ["rls-import"]);
		assert.deepEqual(await visible(userId, "copilot"), ["rls-copilot"]);
		assert.deepEqual(await visible(userId, ""), []);
		assert.deepEqual(
			await withReadSnapshot("all", async (store) => {
				const { rows } = await store.query<{ id: string }>(
					"select id from run where id in ('rls-copilot', 'rls-import') order by id",
				);
				return rows.map((r) => r.id);
			}),
			[],
		);
		await owner.query(
			"delete from run where id in ('rls-copilot', 'rls-import')",
		);
	});
});
