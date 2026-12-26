import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
	PgDialect,
	PgTable,
	PgView,
} from "drizzle-orm/pg-core";
import { Client } from "pg";
import type { RegisteredRow } from "#/capabilities/corpus/phrases";
import {
	type ExperienceFields,
	experienceCondition,
	personCondition,
} from "#/kernel/search/fields";
import { predicateKey, predicateSchema, TRUE } from "#/kernel/search/predicate";
import type { SearchSpec } from "#/kernel/search/query";
import {
	baselineSchema,
	checkSchemaReady,
	LEGACY_SPECS_MESSAGE,
	type Migration,
	migrateSchema,
	readMigrations,
	resolveMigrationsDir,
	schemaReadyProblem,
} from "#/platform/db/migrations";
import * as declared from "#/platform/db/schema";
import { isolatedDatabase } from "../scripts/evaluation/database";
import { catalogOf, tempSchema } from "../scripts/evaluation/schema-name";

const base = process.env.DATABASE_URL;
if (!base) throw new Error("DATABASE_URL 未配置");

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
const { parseWhereToPredicate, restricted } = await import(
	"#/platform/db/sandbox"
);
const { compilePredicate } = await import("#/platform/db/predicate-sql");
const { upgradeSearchSpecs } = await import("../scripts/upgrade-search-specs");
const { REGISTERED_COLUMNS, registeredLinks } = await import(
	"#/capabilities/corpus/phrases"
);
const { SEGMENT_CONTENT, verdictKeySql } = await import(
	"#/capabilities/search/verdict"
);

after(async () => {
	await pool.end();
	await owner.end();
	await isolated.close();
});

const migrations = readMigrations();
const dialect = new PgDialect();
const EXPORTS: unknown[] = Object.values(declared);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable));
const VIEWS = EXPORTS.filter((value): value is PgView => is(value, PgView));

function migration(version: string, body: string): Migration {
	return {
		version,
		sql: body,
		checksum: createHash("sha256").update(body).digest("hex"),
	};
}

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
	const legacy = { schema: tempSchema(), catalog: "" };
	legacy.catalog = catalogOf(legacy.schema);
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

describe("0003 把存量库升到「每份资料自带档案与可见范围」", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0003 = migrations.filter((one) => one.version < "0003");
	const through0003 = {
		...old,
		migrations: migrations.filter((one) => one.version < "0004"),
	};
	const TECH = "示例科技>技术中心";
	const SALES = "示例科技>销售中心";
	const VIEWERS = {
		all: { scope: "*", modules: "pool" },
		allWithoutPool: { scope: "*", modules: "" },
		tech: { scope: "u-tech", modules: "pool" },
		sales: { scope: "u-sales", modules: "pool" },
		techWithoutPool: { scope: "u-nopool", modules: "pool" },
	};
	type Viewer = (typeof VIEWERS)[keyof typeof VIEWERS];

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	async function owned<T extends Record<string, unknown>>(query: string) {
		await client.query(`set search_path to "${old.schema}"`);
		try {
			return (await client.query<T>(query)).rows;
		} finally {
			await client.query("reset search_path");
		}
	}

	/** 以只读角色、按查看者的数据范围读一遍，结果排好序便于整体比较。 */
	async function seen(viewer: Viewer, query: string) {
		await client.query("begin");
		try {
			await client.query(`set local search_path to "${old.schema}"`);
			await client.query(
				"select set_config('talent.scope', $1, true), set_config('talent.modules', $2, true)",
				[viewer.scope, viewer.modules],
			);
			await client.query("set local role talent_reader");
			const { rows } = await client.query(query);
			return rows.map((row) => JSON.stringify(row)).sort();
		} finally {
			await client.query("rollback");
		}
	}

	const SAME = {
		cards: "select person_id, name from person_card",
		external: "select id from profile_source where source_kind <> 'hris'",
		employment: "select person_id, emp_id, cur_dept from employment",
		educations:
			"select distinct person_id, school, education_level from person_education",
		identities: "select distinct person_id, kind, value from person_identity",
		interviews: `select p.person_id, p.external_id, p.outcome, count(r.id)::int as rounds
			from interview_process p left join interview_round r on r.process_id = p.id group by 1, 2, 3`,
	};
	const EXPERIENCES = {
		before: `select distinct e.person_id, e.content_key, e.months from experience e
			join profile_experience pe on pe.experience_id = e.id`,
		after: "select distinct person_id, content_key, months from experience",
	};

	async function visibleTo(viewer: Viewer, experiences: string) {
		const result: Record<string, string[]> = {
			experiences: await seen(viewer, experiences),
		};
		for (const [name, query] of Object.entries(SAME))
			result[name] = await seen(viewer, query);
		return result;
	}

	const visibleBefore: Record<string, Record<string, string[]>> = {};

	test("升级前：人事同步、两版 PDF、招聘批次、按组织可见的资料、共用的经历与面试记录都在库里", async () => {
		assert.deepEqual(
			before0003.map((one) => one.version),
			["0001_initial", "0002_hot_path_indexes"],
		);
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0003 });
		await owned(`
			insert into auth_user (id, name, email, username, external_pool_access) values
				('u-tech', '技术招聘', 'tech@example.invalid', 'tech', 'operate'),
				('u-sales', '销售招聘', 'sales@example.invalid', 'sales', 'operate'),
				('u-nopool', '技术经理', 'manager@example.invalid', 'manager', 'none');
			insert into account_scope (user_id, org_path) values
				('u-tech', '${TECH}'), ('u-sales', '${SALES}'), ('u-nopool', '${TECH}');

			insert into person (person_id, name, education_level, education_rank, school, major, graduation_year, school_tier, overseas_educated) values
				('E1', '甲一', '硕士', 4, '合成大学', '计算机', 2015, '985', false),
				('E2', '乙二', '本科', 3, '样例学院', '市场营销', 2012, '', null),
				('E3', '丙三', '', null, '', '', null, '', null),
				('C1', '丁四', '', null, '', '', null, '', null),
				('C2', '戊五', '', null, '', '', null, '', null),
				('C3', '己六', '', null, '', '', null, '', null),
				('L1', '庚七', '', null, '', '', null, '', null);
			insert into employment (person_id, emp_id, cur_dept, cur_dept_path, cur_title, hire_date, recruitment) values
				('E1', 'A001', '平台部', '${TECH}>平台部', '平台工程师', '2020-01-01', '校招'),
				('E2', 'A002', '销售中心', '${SALES}', '销售经理', '2021-06-01', '社招'),
				('E3', 'A003', '', '', '', null, '');

			insert into resume_file (id, sha256, size_bytes) values
				('f1', 'sha-1', 100), ('f2', 'sha-2', 100), ('f3', 'sha-3', 100), ('f4', 'sha-4', 100);
			insert into profile_source (id, person_id, source_kind, captured_at) values
				('h-e1', 'E1', 'hris', '2026-01-01T12:00:00Z'),
				('h-e3', 'E3', 'hris', '2026-01-01T12:00:00Z');
			insert into profile_source (id, person_id, source_kind, visibility, org_path, resume_file_id, filename, created_by, captured_at, recruitment, parsed) values
				('c1-pdf-old', 'C1', 'pdf_resume', 'public', null, 'f1', '丁四-旧.pdf', 'u-tech', '2026-02-01T10:00:00Z', '',
					'{"name":"丁四","education":"本科","school":"前置学院","contacts":{"phone":"13800000001"}}'),
				('c1-pdf-new', 'C1', 'pdf_resume', 'public', null, 'f2', '丁四-新.pdf', 'u-tech', '2026-03-01T23:30:00Z', '',
					'{"name":"丁四","education":"硕士","school":"合成大学","major":"软件工程","graduationYear":"2018","schoolTier":"211","overseas":true,"recruitment":"内推","contacts":{"phone":"13800000002"}}'),
				('c1-batch', 'C1', 'recruiting_batch', 'org', '${TECH}', null, null, null, '2026-02-15T12:00:00Z', '猎头',
					'{"name":"丁四","education":"硕士","school":"合成大学","recruitment":"内推","contacts":{"email":"c1@example.invalid"}}'),
				('e2-pdf', 'E2', 'pdf_resume', 'public', null, 'f3', '乙二.pdf', 'u-sales', '2026-01-20T12:00:00Z', '',
					'{"name":"乙二","education":"本科","school":"样例学院"}'),
				('c2-batch', 'C2', 'recruiting_batch', 'org', '${SALES}', null, null, null, '2026-02-20T12:00:00Z', '',
					'{"name":"戊五","education":"学士","graduationYear":"不详"}'),
				('c3-batch', 'C3', 'recruiting_batch', 'public', null, null, null, null, '2026-01-05T12:00:00Z', '',
					'{"name":"己六"}'),
				('c3-pdf', 'C3', 'pdf_resume', 'public', null, 'f4', '己六.pdf', 'u-sales', '2026-04-01T12:00:00Z', '',
					'{"name":"己六","contacts":{"email":"c3@example.invalid"}}');

			insert into experience (person_id, kind, experience_type, start_date, end_date, company, department, department_path, title, description, months, extract_version, extract_prompt_hash, extract_content_hash, align_version) values
				('E1', 'internal', 'work', '2020-01-01', null, '', '平台部', '${TECH}>平台部', '平台工程师', '', 60, null, null, null, null),
				('E1', 'external', 'work', '2015-07-01', '2019-12-31', '前东家', '', '', '后端工程师', '', 54, null, null, null, null),
				('E2', 'external', 'work', '2012-07-01', '2021-05-31', '渠道公司', '', '', '销售代表', '', 107, null, null, null, null),
				('C1', 'external', 'work', '2018-07-01', '2022-06-30', '云图科技', '', '', '算法工程师', '推荐系统', 48, 3, 'prompt-hash', 'content-hash', 2),
				('C1', 'external', 'work', '2022-07-01', null, '星河数据', '', '', '数据分析师', '', 40, null, null, null, null),
				('C1', 'external', 'internship', '2017-07-01', '2017-09-30', '海岸网络', '', '', '实习生', '', 3, null, null, null, null),
				('C2', 'external', 'work', '2019-01-01', null, '远洋贸易', '', '', '客户经理', '', 80, null, null, null, null),
				('C3', 'external', 'work', '2016-09-01', null, '晨光教育', '', '', '讲师', '', 110, null, null, null, null),
				('L1', 'external', 'work', '2010-01-01', '2012-12-31', '旧公司', '', '', '旧岗位', '', 36, null, null, null, null);
			insert into profile_experience (profile_id, person_id, experience_id)
				select link.profile_id, e.person_id, e.id from experience e
				join (values ('平台工程师', 'h-e1'), ('后端工程师', 'h-e1'), ('销售代表', 'e2-pdf'),
					('算法工程师', 'c1-pdf-new'), ('算法工程师', 'c1-batch'), ('数据分析师', 'c1-pdf-new'), ('实习生', 'c1-batch'),
					('客户经理', 'c2-batch'), ('讲师', 'c3-pdf')) link(title, profile_id) on link.title = e.title;
			insert into phrase (text) values ('推荐系统'), ('算法工程师');
			insert into experience_phrase (experience_id, route, phrase_id, engagement)
				select e.id, tagged.route, ph.id, tagged.engagement from experience e
				join (values ('description', '推荐系统', '主导'), ('title', '算法工程师', null)) tagged(route, text, engagement) on true
				join phrase ph on ph.text = tagged.text where e.title = '算法工程师';

			insert into person_education (person_id, visibility, org_path, school, major, education_level, education_rank) values
				('C1', 'public', null, '合成大学', '软件工程', '硕士', 4),
				('C1', 'org', '${TECH}', '合成大学', '软件工程', '硕士', 4),
				('C1', 'org', '${TECH}', '前置学院', '', '本科', 3),
				('C3', 'public', null, '示范大学', '', '本科', 3),
				('C2', 'public', null, '无资料范围里的学校', '', '', null);
			insert into person_identity (person_id, kind, value, visibility, org_path) values
				('E1', 'emp_id', 'A001', null, null),
				('E1', 'phone', '13900000001', null, null),
				('E3', 'emp_id', 'A003', null, null),
				('C1', 'phone', '13800000002', 'public', null),
				('C1', 'email', 'c1@example.invalid', 'org', '${TECH}'),
				('C1', 'candidate_id', 'ATS-1', 'org', '${TECH}'),
				('C2', 'candidate_id', 'ATS-2', 'org', '${SALES}'),
				('C3', 'email', 'c3@example.invalid', 'public', null),
				('L1', 'emp_id', 'A009', null, null);

			insert into interview_process (person_id, external_id, visibility, org_path, captured_at, job_title, outcome) values
				('C1', 'IV-1', 'org', '${TECH}', '2026-02-15', '算法工程师', '通过'),
				('C1', 'IV-2', 'org', '${TECH}', '2026-02-15', '数据工程师', '未通过'),
				('C2', 'IV-3', 'org', '${SALES}', '2026-02-20', '客户经理', '通过'),
				('C3', 'IV-4', 'public', null, '2026-01-05', '讲师', '未通过');
			insert into interview_round (process_id, person_id, round_no, round_name, comment)
				select p.id, p.person_id, r.round_no, r.round_name, '合成评语' from interview_process p
				join (values ('IV-1', 1, '一面'), ('IV-1', 2, '二面'), ('IV-2', 1, '一面'), ('IV-3', 1, '一面'), ('IV-4', 1, '一面'))
					r(external_id, round_no, round_name) on r.external_id = p.external_id;

			insert into resume_import (id, owner_id, file_id, filename, status, person_id) values
				('import-1', 'u-tech', 'f2', '丁四-新.pdf', 'added', 'C1');
		`);
		for (const [name, viewer] of Object.entries(VIEWERS))
			visibleBefore[name] = await visibleTo(viewer, EXPERIENCES.before);
		assert.equal(visibleBefore.all?.cards?.length, 6);
		assert.equal(visibleBefore.tech?.interviews?.length, 3);
		assert.equal(visibleBefore.sales?.interviews?.length, 2);
		assert.deepEqual(visibleBefore.techWithoutPool?.external, []);
	});

	test("面试记录在同一可见范围里找不到外部资料时整个升级中止，库停在升级前", async () => {
		await owned(`insert into interview_process (person_id, external_id, visibility, org_path)
			values ('C2', 'IV-无归属', 'public', null)`);
		await assert.rejects(
			migrateSchema(client, through0003),
			/0003_unified_source_visibility 执行失败：有面试记录在同一可见范围内找不到外部资料/,
		);
		const [state] = await owned<{ links: number; applied: number }>(
			`select (select count(*)::int from profile_experience) as links,
				(select count(*)::int from schema_migrations) as applied`,
		);
		assert.deepEqual(state, { links: 9, applied: 2 });
		await owned(
			"delete from interview_process where external_id = 'IV-无归属'",
		);
	});

	test("升级后每位查看者看到的人、资料、经历、教育、身份与面试记录和升级前一模一样", async () => {
		assert.deepEqual(await migrateSchema(client, through0003), [
			"0003_unified_source_visibility",
		]);
		for (const [name, viewer] of Object.entries(VIEWERS))
			assert.deepEqual(
				await visibleTo(viewer, EXPERIENCES.after),
				visibleBefore[name],
				name,
			);
	});

	test("档案与可见范围落到各份资料上：人事资料按任职组织可见，同一范围只有最新一份生效", async () => {
		assert.deepEqual(
			await owned("select * from person order by person_id"),
			["C1", "C2", "C3", "E1", "E2", "E3", "L1"].map((id) => ({
				person_id: id,
				is_employee: id.startsWith("E"),
			})),
		);
		assert.deepEqual(
			await owned(`select s.person_id, s.visibility, s.org_path, s.active, s.name, s.education_level, s.education_rank,
					s.school, s.graduation_year, s.recruitment, s.contacts, e.emp_id
				from profile_source s join employment e on e.source_id = s.id
				where s.source_kind = 'hris' order by s.person_id`),
			[
				{
					person_id: "E1",
					visibility: "org",
					org_path: `${TECH}>平台部`,
					active: true,
					name: "甲一",
					education_level: "硕士",
					education_rank: 4,
					school: "合成大学",
					graduation_year: 2015,
					recruitment: "校招",
					contacts: null,
					emp_id: "A001",
				},
				{
					person_id: "E2",
					visibility: "org",
					org_path: SALES,
					active: true,
					name: "乙二",
					education_level: "本科",
					education_rank: 3,
					school: "样例学院",
					graduation_year: 2012,
					recruitment: "社招",
					contacts: null,
					emp_id: "A002",
				},
				{
					person_id: "E3",
					visibility: "org",
					org_path: "",
					active: true,
					name: "丙三",
					education_level: "",
					education_rank: null,
					school: "",
					graduation_year: null,
					recruitment: "",
					contacts: null,
					emp_id: "A003",
				},
			],
		);
		assert.deepEqual(
			await owned(`select id, active, batch_key, captured_day::text, name, education_level, education_rank, school, major,
					graduation_year, school_tier, overseas_educated, recruitment, contacts
				from profile_source where source_kind <> 'hris' order by id`),
			[
				{
					id: "c1-batch",
					active: true,
					batch_key: "ATS-1",
					captured_day: "2026-02-15",
					name: "丁四",
					education_level: "硕士",
					education_rank: 4,
					school: "合成大学",
					major: "",
					graduation_year: null,
					school_tier: "",
					overseas_educated: null,
					recruitment: "猎头",
					contacts: { phone: "", email: "c1@example.invalid", wechat: "" },
				},
				{
					id: "c1-pdf-new",
					active: true,
					batch_key: null,
					captured_day: "2026-03-01",
					name: "丁四",
					education_level: "硕士",
					education_rank: 4,
					school: "合成大学",
					major: "软件工程",
					graduation_year: 2018,
					school_tier: "211",
					overseas_educated: true,
					recruitment: "内推",
					contacts: { phone: "13800000002", email: "", wechat: "" },
				},
				{
					id: "c1-pdf-old",
					active: false,
					batch_key: null,
					captured_day: "2026-02-01",
					name: "丁四",
					education_level: "本科",
					education_rank: 3,
					school: "前置学院",
					major: "",
					graduation_year: null,
					school_tier: "",
					overseas_educated: null,
					recruitment: "",
					contacts: { phone: "13800000001", email: "", wechat: "" },
				},
				{
					id: "c2-batch",
					active: true,
					batch_key: "ATS-2",
					captured_day: "2026-02-20",
					name: "戊五",
					education_level: "",
					education_rank: null,
					school: "",
					major: "",
					graduation_year: null,
					school_tier: "",
					overseas_educated: null,
					recruitment: "",
					contacts: { phone: "", email: "", wechat: "" },
				},
				{
					id: "c3-batch",
					active: false,
					batch_key: "legacy:c3-batch",
					captured_day: "2026-01-05",
					name: "己六",
					education_level: "",
					education_rank: null,
					school: "",
					major: "",
					graduation_year: null,
					school_tier: "",
					overseas_educated: null,
					recruitment: "",
					contacts: { phone: "", email: "", wechat: "" },
				},
				{
					id: "c3-pdf",
					active: true,
					batch_key: null,
					captured_day: "2026-04-01",
					name: "己六",
					education_level: "",
					education_rank: null,
					school: "",
					major: "",
					graduation_year: null,
					school_tier: "",
					overseas_educated: null,
					recruitment: "",
					contacts: { phone: "", email: "c3@example.invalid", wechat: "" },
				},
				{
					id: "e2-pdf",
					active: true,
					batch_key: null,
					captured_day: "2026-01-20",
					name: "乙二",
					education_level: "本科",
					education_rank: 3,
					school: "样例学院",
					major: "",
					graduation_year: null,
					school_tier: "",
					overseas_educated: null,
					recruitment: "",
					contacts: { phone: "", email: "", wechat: "" },
				},
			],
		);
		assert.deepEqual(
			await owned(
				"select target_person_id, person_id, status from resume_import",
			),
			[{ target_person_id: null, person_id: "C1", status: "added" }],
		);
	});

	test("每条事实只归一份资料：两份资料共用的经历各存一行并带着解析结果，没有资料可归的清掉", async () => {
		assert.deepEqual(
			await owned(`select e.source_id, e.title, e.extract_version, e.extract_prompt_hash, e.extract_content_hash, e.align_version,
					array(select ep.route || ':' || ph.text || ':' || coalesce(ep.engagement, '') from experience_phrase ep
						join phrase ph on ph.id = ep.phrase_id where ep.experience_id = e.id order by 1) as phrases
				from experience e order by e.source_id, e.title`),
			[
				["c1-batch", "实习生"],
				["c1-batch", "算法工程师", true],
				["c1-pdf-new", "数据分析师"],
				["c1-pdf-new", "算法工程师", true],
				["c2-batch", "客户经理"],
				["c3-pdf", "讲师"],
				["e2-pdf", "销售代表"],
				["h-e1", "后端工程师"],
				["h-e1", "平台工程师"],
			].map(([source_id, title, derived]) => ({
				source_id,
				title,
				extract_version: derived ? 3 : null,
				extract_prompt_hash: derived ? "prompt-hash" : null,
				extract_content_hash: derived ? "content-hash" : null,
				align_version: derived ? 2 : null,
				phrases: derived
					? ["description:推荐系统:主导", "title:算法工程师:"]
					: [],
			})),
		);
		const [shared] = await owned<{ keys: number; ids: number }>(
			`select count(distinct content_key)::int as keys, count(distinct id)::int as ids
			from experience where title = '算法工程师'`,
		);
		assert.deepEqual(shared, { keys: 1, ids: 2 });
		// 副本用的是经历表自己的序列，之后新写入的经历不会撞上它们的编号。
		await owned(`insert into experience (source_id, person_id, kind, start_date, title, months)
			values ('c2-batch', 'C2', 'external', '2015-01-01', '升级后新写入', 12)`);

		assert.deepEqual(
			await owned(
				"select source_id, kind, value from person_identity order by source_id, kind",
			),
			[
				{ source_id: "c1-batch", kind: "candidate_id", value: "ATS-1" },
				{ source_id: "c1-batch", kind: "email", value: "c1@example.invalid" },
				{ source_id: "c1-pdf-new", kind: "phone", value: "13800000002" },
				{ source_id: "c2-batch", kind: "candidate_id", value: "ATS-2" },
				{ source_id: "c3-pdf", kind: "email", value: "c3@example.invalid" },
				{ source_id: "h-e1", kind: "emp_id", value: "A001" },
				{ source_id: "h-e1", kind: "phone", value: "13900000001" },
				{ source_id: "h-e3", kind: "emp_id", value: "A003" },
			],
		);
		assert.deepEqual(
			await owned(
				"select source_id, school from person_education order by source_id, school",
			),
			[
				{ source_id: "c1-batch", school: "前置学院" },
				{ source_id: "c1-batch", school: "合成大学" },
				{ source_id: "c1-pdf-new", school: "合成大学" },
				{ source_id: "c3-pdf", school: "示范大学" },
			],
		);
		assert.deepEqual(
			await owned(`select p.external_id, p.source_id, count(r.id)::int as rounds
				from interview_process p left join interview_round r on r.process_id = p.id group by 1, 2 order by 1`),
			[
				{ external_id: "IV-1", source_id: "c1-batch", rounds: 2 },
				{ external_id: "IV-2", source_id: "c1-batch", rounds: 1 },
				{ external_id: "IV-3", source_id: "c2-batch", rounds: 1 },
				{ external_id: "IV-4", source_id: "c3-batch", rounds: 1 },
			],
		);
		const [gone] = await owned<{ links: string | null }>(
			"select to_regclass('profile_experience')::text as links",
		);
		assert.equal(gone?.links, null);
	});

	test("删掉一份资料只带走它自己的事实，同一个人别的资料与面试记录原样留着", async () => {
		await owned("delete from profile_source where id = 'c1-batch'");
		assert.deepEqual(
			await owned(`select
				array(select title from experience where person_id = 'C1' order by 1) as experiences,
				array(select kind from person_identity where person_id = 'C1' order by 1) as identities,
				array(select school from person_education where person_id = 'C1' order by 1) as educations,
				(select count(*)::int from interview_process where person_id = 'C1') as interviews,
				(select count(*)::int from interview_round where person_id = 'C1') as rounds`),
			[
				{
					experiences: ["数据分析师", "算法工程师"],
					identities: ["phone"],
					educations: ["合成大学"],
					interviews: 0,
					rounds: 0,
				},
			],
		);
		await owned("delete from profile_source where id = 'c3-pdf'");
		assert.deepEqual(
			await owned(
				"select external_id from interview_process where person_id = 'C3'",
			),
			[{ external_id: "IV-4" }],
		);
	});

	test("接着升到最新一版，库通过只读核对", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0004_unified_conclusion",
			"0005_operations_audit",
			"0006_unified_run",
			"0007_canonical_condition_tree",
			"0008_primitives_hardening",
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(schemaReadyProblem(await checkSchemaReady(client, old)), null);
	});
});

describe("0004 把模型的结论并进一张按内容寻址的结论表", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0004 = migrations.filter((one) => one.version < "0004");
	/** 升级前库里的抽取提示词指纹与它对应的解析标准，都是旧代码写进库里的值。 */
	const PROMPT_HASH =
		"acc8206c38193c3083d555dcb8900c958dba4ac02c0f6d135675f3cc541eff71";
	const EXTRACT_STANDARD =
		"d1e3f1bf87918081cea06e35d44de2abf6d22aed9038a5866147b4e05fca5b6e";
	const CATALOG_HASH = `(select encode(sha256(convert_to(tree::text, 'UTF8')), 'hex') from (
		select coalesce(jsonb_agg(jsonb_build_array(seq_l1, seq_l2) order by seq_l1 collate "C", seq_l2 collate "C"), '[]'::jsonb) as tree
		from sequence_catalog) s)`;
	const OLD_INPUT =
		"encode(sha256(convert_to(jsonb_build_array(e.title, e.company, e.description)::text, 'UTF8')), 'hex')";
	const sha = (text: string) =>
		`encode(sha256(convert_to(${text}, 'UTF8')), 'hex')`;

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	async function owned<T extends Record<string, unknown>>(query: string) {
		await client.query(`set search_path to "${old.schema}"`);
		try {
			return (await client.query<T>(query)).rows;
		} finally {
			await client.query("reset search_path");
		}
	}

	test("升级前：解析结果记在经历的八个列上，核验结论、解析请求与待判词各在各的表里", async () => {
		assert.deepEqual(
			before0004.map((one) => one.version),
			[
				"0001_initial",
				"0002_hot_path_indexes",
				"0003_unified_source_visibility",
			],
		);
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0004 });
		await owned(`
			insert into person (person_id, is_employee) values ('P1', true), ('P2', true);
			insert into profile_source (id, person_id, source_kind, visibility, org_path, active, captured_day, name) values
				('h-p1', 'P1', 'hris', 'org', '示例科技', true, '2026-01-01', '合成甲'),
				('h-p2', 'P2', 'hris', 'org', '示例科技', true, '2026-01-01', '合成乙');
			insert into sequence_catalog (seq_l1, seq_l2) values ('技术', '算法');

			insert into experience (source_id, person_id, kind, start_date, title, company, description, months,
				extract_version, extract_prompt_hash, extract_content_hash, extract_failed,
				align_version, align_prompt_hash, align_catalog_hash, align_failed, seq_inferred_l1, seq_inferred_l2) values
				('h-p1', 'P1', 'external', '2018-01-01', '算法工程师', '甲公司', '负责推荐系统', 24,
					1, '${PROMPT_HASH}', 'content-1', false, 1, 'align-prompt', ${CATALOG_HASH}, false, '技术', '算法'),
				('h-p2', 'P2', 'external', '2019-01-01', '算法工程师', '甲公司', '负责推荐系统', 12,
					1, '${PROMPT_HASH}', 'content-1', false, 1, 'align-prompt', ${CATALOG_HASH}, false, '技术', '算法'),
				('h-p1', 'P1', 'external', '2016-01-01', '讲师', '乙学校', '', 12,
					null, null, 'text-indexed', false, null, null, null, false, '', ''),
				('h-p1', 'P1', 'external', '2014-01-01', '顾问', '丙公司', '做咨询', 12,
					1, 'older-prompt-hash', 'content-3', true, 1, 'align-prompt', 'stale-catalog', true, '', ''),
				('h-p1', 'P1', 'external', '2012-01-01', '实习生', '丁公司', '还没解析', 6,
					null, null, null, false, null, null, null, false, '', '');

			insert into experience_verdict (rubric_version, criterion_key, content, verdict, match_score, quote, reason)
			select 'assess-v3:fp:model', 'criterion-1',
				md5(jsonb_build_array(e.content_key, coalesce(e.extract_content_hash, md5('[]')), e.seq_inferred_l1, e.seq_inferred_l2)::text),
				'fit', 90, '负责推荐系统', '做过推荐'
			from experience e where e.person_id = 'P1' and e.title = '算法工程师';
			insert into experience_verdict (rubric_version, criterion_key, content, verdict) values
				('assess-v3:fp:model', 'criterion-1', 'content-of-a-deleted-experience', 'unfit');

			insert into derive_request (standard, input_key, result, failed)
			select '${EXTRACT_STANDARD}', ${OLD_INPUT}, '{"items":[{"text":"推荐系统","depth":"主导"}]}', false
			from experience e where e.person_id = 'P1' and e.title = '算法工程师';
			insert into derive_request (standard, input_key, result, failed)
			select 'standard-of-an-older-prompt', ${OLD_INPUT}, '{"items":[{"text":"旧提示词的结果","depth":"做过"}]}', false
			from experience e where e.person_id = 'P1' and e.title = '算法工程师';
			insert into derive_request (standard, input_key, result, failed)
			select '${EXTRACT_STANDARD}', ${OLD_INPUT}, null, true
			from experience e where e.title = '顾问';
			insert into derive_request (standard, input_key, result, failed)
			select ${sha("'1:align-prompt'")}, ${OLD_INPUT}, '{"seq":"算法（技术）"}', false
			from experience e where e.person_id = 'P1' and e.title = '算法工程师';
			insert into derive_request (standard, input_key, result, failed)
			select '${EXTRACT_STANDARD}', ${OLD_INPUT}, null, false
			from experience e where e.title = '实习生';

			insert into completion_cache (identity, text_sha, payload) values ('cached', 'sha', '{}');
			insert into review_word (guide_identity, word, people, near, judge, judgment) values
				('old-guide', '数分', 3, '[]', 'model:old', '{"kind":"自成一项","target":"","why":""}');
			insert into task_run (kind, processed, log, finished_at, error) values
				('derive', 5, '{}', now(), null),
				('derive', 0, '{}', now(), '端点连不上'),
				('review', null, '{}', null, null);
		`);
	});

	test("升级后：经历只留水位，旧表与八个列都没了，库通过只读核对", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0004_unified_conclusion",
			"0005_operations_audit",
			"0006_unified_run",
			"0007_canonical_condition_tree",
			"0008_primitives_hardening",
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(schemaReadyProblem(await checkSchemaReady(client, old)), null);
		const [catalog] = await owned<{ hash: string }>(
			`select left(${CATALOG_HASH}, 16) as hash`,
		);
		assert.ok(catalog);
		const current = `align-v1:${catalog.hash}:f86d2b6cb858`;
		assert.deepEqual(
			await owned(
				"select person_id, title, extract_applied, align_applied from experience order by start_date",
			),
			[
				["P1", "实习生", null, null],
				[
					"P1",
					"顾问",
					"extract-v1:legacy-older-prompt!",
					"align-v1:stale-catalog:f86d2b6cb858!",
				],
				["P1", "讲师", "text", null],
				["P1", "算法工程师", "extract-v1:e7f6aa6dfbb4", current],
				["P2", "算法工程师", "extract-v1:e7f6aa6dfbb4", current],
			].map(([person_id, title, extract_applied, align_applied]) => ({
				person_id,
				title,
				extract_applied,
				align_applied,
			})),
		);
		const [gone] = await owned<{ tables: number; columns: number }>(
			`select
				(select count(*)::int from unnest(array['experience_verdict', 'derive_request', 'completion_cache', 'embedding_cache']) t
					where to_regclass(t) is not null) as tables,
				(select count(*)::int from information_schema.columns
					where table_schema = current_schema() and table_name = 'experience'
						and (column_name like 'extract\\_%' or column_name like 'align\\_%')
						and column_name not in ('extract_applied', 'align_applied')) as columns`,
		);
		assert.deepEqual(gone, { tables: 0, columns: 0 });
	});

	test("核验结论原样带过来，按升级后的键读得到；对不上任何现有经历的不迁", async () => {
		assert.deepEqual(
			await owned(`select c.fn_version, c.output, c.failed,
					c.input_key = ${sha(
						"'criterion-1' || E'\\x1f' || md5(jsonb_build_array(e.content_key, coalesce(e.extract_applied, ''), e.seq_inferred_l1, e.seq_inferred_l2)::text)",
					)} as reachable
				from conclusion c
				join experience e on e.person_id = 'P1' and e.title = '算法工程师'
				where c.kind = 'assess'`),
			[
				{
					fn_version: "assess-v3:fp:model",
					output: {
						verdict: "fit",
						score: 90,
						quote: "负责推荐系统",
						reason: "做过推荐",
					},
					failed: false,
					reachable: true,
				},
			],
		);
	});

	test("解析结果按新输入键迁入：同样的文字共用一份，旧提示词的和没答完的不迁，没能作答的照记", async () => {
		const [catalog] = await owned<{ hash: string }>(
			`select left(${CATALOG_HASH}, 16) as hash`,
		);
		assert.deepEqual(
			await owned(`select c.kind, c.fn_version, c.output, c.failed,
					array(select e.person_id || ':' || e.title from experience e
						where e.derive_input_key = c.input_key order by 1) as used_by
				from conclusion c where c.kind in ('extract', 'align') order by c.kind, c.failed`),
			[
				{
					kind: "align",
					fn_version: `align-v1:${catalog?.hash}:f86d2b6cb858`,
					output: { seq: "算法（技术）" },
					failed: false,
					used_by: ["P1:算法工程师", "P2:算法工程师"],
				},
				{
					kind: "extract",
					fn_version: "extract-v1:e7f6aa6dfbb4",
					output: { items: [{ text: "推荐系统", depth: "主导" }] },
					failed: false,
					used_by: ["P1:算法工程师", "P2:算法工程师"],
				},
				{
					kind: "extract",
					fn_version: "extract-v1:e7f6aa6dfbb4",
					output: null,
					failed: true,
					used_by: ["P1:顾问"],
				},
			],
		);
	});

	test("任务记录补上状态，没收尾的记成已中断；待判词队列清空后按新口径重收", async () => {
		assert.deepEqual(
			await owned(
				"select t.kind, x.status, x.error from task_run t join run x on x.id = t.run_id order by t.id",
			),
			[
				{ kind: "derive", status: "done", error: null },
				{ kind: "derive", status: "failed", error: "端点连不上" },
				{ kind: "review", status: "failed", error: "interrupted" },
			],
		);
		assert.deepEqual(await owned("select word from review_word"), []);
		await owned(`insert into review_word (fn_version, word, people, writers, near)
			values ('review-v1:x', '数分', 3, 3, '[]')`);
		const [queued] = await owned<{ keyed: boolean }>(
			`select input_key = md5(word || E'\\x1f' || people::text || E'\\x1f' || near::text) as keyed from review_word`,
		);
		assert.equal(queued?.keyed, true);
	});
});

describe("0005 审计带上入口与令牌，搜索记录只归发起人，清单自带条件摘要", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0005 = migrations.filter((one) => one.version < "0005");
	const conditions = (...list: Record<string, unknown>[]) =>
		JSON.stringify({ query: { conditions: list } });

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	async function owned<T extends Record<string, unknown>>(
		query: string,
		params?: unknown[],
	) {
		await client.query(`set search_path to "${old.schema}"`);
		try {
			return (await client.query<T>(query, params)).rows;
		} finally {
			await client.query("reset search_path");
		}
	}

	/** 以只读角色、按账号的数据范围读，返回排好序的编号。 */
	async function turnsSeenBy(scope: string) {
		await client.query("begin");
		try {
			await client.query(`set local search_path to "${old.schema}"`);
			await client.query("select set_config('talent.scope', $1, true)", [
				scope,
			]);
			await client.query("set local role talent_reader");
			const { rows } = await client.query<{ id: string }>(
				"select id from search_turn order by id",
			);
			return rows.map((row) => row.id);
		} finally {
			await client.query("rollback");
		}
	}

	test("升级前：各类审计、两个人的搜索、带搜索和不带搜索的清单都在库里", async () => {
		assert.deepEqual(
			before0005.map((one) => one.version),
			[
				"0001_initial",
				"0002_hot_path_indexes",
				"0003_unified_source_visibility",
				"0004_unified_conclusion",
			],
		);
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0005 });
		await owned(`
			insert into auth_user (id, name, email, username) values
				('u-a', '合成甲', 'u-a@users.invalid', 'u.a'), ('u-b', '合成乙', 'u-b@users.invalid', 'u.b');
			insert into audit_event (user_id, action, text, person_ids, account_id) values
				('u-a', 'workspace-op', '登记联系 1 人', array['P1'], null),
				('u-a', 'workspace-op', '经访问令牌 ts_synthet：新建清单「合成清单」', null, null),
				('u-a', 'view', null, array['P1'], null),
				('u-a', 'view', null, array['P1'], null),
				('u-a', 'search', '推荐系统', null, null),
				('u-a', 'create-account', null, null, 'u-b'),
				(null, 'derive-read', null, array['P1'], null);
		`);
		await owned(
			`insert into search_turn (id, owner_id, root_turn_id, parent_turn_id, spec, created_at) values
				('t-a1', 'u-a', 't-a1', null, $1, now() - interval '2 hours'),
				('t-a2', 'u-a', 't-a1', 't-a1', $2, now() - interval '1 hour'),
				('t-b1', 'u-b', 't-b1', null, $3, now())`,
			[
				conditions({ id: "c1", label: "旧条件", mode: "must" }),
				conditions(
					{ id: "c1", label: "做过推荐", mode: "must" },
					{ id: "c2", label: "带过团队", mode: "boost" },
					{ id: "c3", label: "外包", mode: "exclude" },
					{ id: "c4", label: "已停用的条件", mode: "must", off: true },
				),
				conditions(),
			],
		);
		await owned(`
			insert into sourcing_list (id, owner_id, name, search_root_id) values
				('l-linked', 'u-a', '带搜索的清单', 't-a1'),
				('l-plain', 'u-a', '普通清单', null),
				('l-empty', 'u-b', '条件为空的清单', 't-b1');
		`);
		assert.deepEqual(
			await turnsSeenBy("u-b"),
			["t-a1", "t-a2", "t-b1"],
			"升级前只读角色读得到别人的搜索",
		);
	});

	test("升级后：存量的审计补上入口，令牌做的认得出来，领取经历的没有入口", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0005_operations_audit",
			"0006_unified_run",
			"0007_canonical_condition_tree",
			"0008_primitives_hardening",
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(
			schemaReadyProblem(await checkSchemaReady(client, old)),
			LEGACY_SPECS_MESSAGE,
			"搜索记录里的旧条件要另外换，换完之前不放行",
		);
		assert.deepEqual(
			await owned(
				`select user_id, action, text, person_ids, account_id, channel,
					num_nonnulls(token_id, resource_type, resource_id, access_day)::int as added
				 from audit_event order by id`,
			),
			[
				["u-a", "workspace-op", "登记联系 1 人", ["P1"], null, "ui"],
				[
					"u-a",
					"workspace-op",
					"经访问令牌 ts_synthet：新建清单「合成清单」",
					null,
					null,
					"mcp",
				],
				["u-a", "view", null, ["P1"], null, "ui"],
				["u-a", "view", null, ["P1"], null, "ui"],
				["u-a", "search", "推荐系统", null, null, "ui"],
				["u-a", "create-account", null, null, "u-b", "ui"],
				[null, "derive-read", null, ["P1"], null, null],
			].map(([user_id, action, text, person_ids, account_id, channel]) => ({
				user_id,
				action,
				text,
				person_ids,
				account_id,
				channel,
				added: 0,
			})),
		);
	});

	test("新约束：维护记录必须带入口，同一天看同一份资源只留一条，没有登录账号的只能是命令行改账号", async () => {
		await assert.rejects(
			owned(
				"insert into audit_event (user_id, action, text) values ('u-a', 'workspace-op', '没有入口')",
			),
			/audit_event_actor_subject_v4/,
		);
		const view = `insert into audit_event (user_id, action, person_ids, channel, resource_type, resource_id, access_day)
			values ('u-a', 'view', array['P1'], 'ui', 'person', 'P1', current_date)`;
		await owned(view);
		await assert.rejects(owned(view), /audit_event_view_idempotent/);
		await owned(`${view}
			on conflict (user_id, action, resource_type, resource_id, access_day)
			where user_id is not null and resource_id is not null and access_day is not null do nothing`);
		assert.deepEqual(
			await owned(
				"select count(*)::int as n from audit_event where resource_id = 'P1'",
			),
			[{ n: 1 }],
		);
		await owned(
			"insert into audit_event (user_id, action, account_id, channel) values (null, 'disable-account', 'u-b', 'system')",
		);
		await assert.rejects(
			owned(
				"insert into audit_event (user_id, action, text, channel) values (null, 'search', '合成', 'system')",
			),
			/audit_event_actor_subject_v4/,
		);
	});

	test("清单带上关联搜索最新一轮里启用的条件；没有条件名可取的先记成通用说法", async () => {
		assert.deepEqual(
			await owned("select id, search_summary from sourcing_list order by id"),
			[
				{ id: "l-empty", search_summary: "搜索条件" },
				{
					id: "l-linked",
					search_summary: "做过推荐、带过团队（加分）、外包（排除）",
				},
				{ id: "l-plain", search_summary: "" },
			],
		);
	});

	test("搜索记录加了行级安全：只读角色只读得到发起人自己的，全部范围照旧读全", async () => {
		assert.deepEqual(await turnsSeenBy("u-a"), ["t-a1", "t-a2"]);
		assert.deepEqual(await turnsSeenBy("u-b"), ["t-b1"]);
		assert.deepEqual(await turnsSeenBy("*"), ["t-a1", "t-a2", "t-b1"]);
		assert.deepEqual(await turnsSeenBy(""), []);
	});
});

describe("0006 搜索理解、助手回复与后台任务的进行状态并进一张运行表", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0006 = migrations.filter((one) => one.version < "0006");
	const step = (text: string) => ({ kind: "note", text });

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	async function owned<T extends Record<string, unknown>>(
		query: string,
		params?: unknown[],
	) {
		await client.query(`set search_path to "${old.schema}"`);
		try {
			return (await client.query<T>(query, params)).rows;
		} finally {
			await client.query("reset search_path");
		}
	}

	/** 以只读角色、按账号的数据范围读运行与它的事件。 */
	async function runsSeenBy(scope: string) {
		await client.query("begin");
		try {
			await client.query(`set local search_path to "${old.schema}"`);
			await client.query("select set_config('talent.scope', $1, true)", [
				scope,
			]);
			await client.query("select set_config('talent.modules', '*', true)");
			await client.query("set local role talent_reader");
			const { rows } = await client.query<{ kind: string; events: number }>(
				`select kind, (select count(*)::int from run_event e where e.run_id = run.id) as events
				 from run order by kind, subject_id`,
			);
			return rows.map((row) => `${row.kind}:${row.events}`);
		} finally {
			await client.query("rollback");
		}
	}

	test("升级前：收尾与没收尾的任务、理解到一半与没理解成的搜索、回复到一半的助手消息都在库里", async () => {
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0006 });
		await owned(`
			insert into auth_user (id, name, email, username, role) values
				('u-a', '合成甲', 'u-a@users.invalid', 'u.a', 'user'),
				('u-admin', '合成管理员', 'u-admin@users.invalid', 'u.admin', 'admin');
			insert into task_run (kind, status, processed, started_at, heartbeat_at, finished_at, log, error) values
				('derive', 'done', 5, now() - interval '3 hours', null, now() - interval '2 hours', array['开始解析', '解析完成'], null),
				('review', 'failed', null, now() - interval '2 hours', null, now() - interval '1 hour', array['开始整理'], '端点连不上'),
				('derive', 'interrupted', 2, now() - interval '1 hour', now() - interval '50 minutes', null, array['开始解析'], null),
				('review', 'running', null, now() - interval '10 minutes', now(), null, '{}', null);
			insert into copilot_session (id, owner_id, title) values ('s-1', 'u-a', '合成会话');
		`);
		await owned(
			`insert into search_turn (id, owner_id, root_turn_id, raw_text, spec, trace, attempt, attempt_started_at, attempt_fault, attempt_done) values
				('t-settled', 'u-a', 't-settled', '做过推荐的人', '{"query":{"conditions":[]}}', $1, 'a-1', now() - interval '1 day', null, true),
				('t-running', 'u-a', 't-running', '带过团队的人', null, $2, 'a-2', now() - interval '5 minutes', null, false),
				('t-failed', 'u-a', 't-failed', '懂支付的人', null, $3, 'a-3', now() - interval '1 hour', 'unreachable', false),
				('t-stopped', 'u-a', 't-stopped', '做过风控的人', null, '[]', 'a-4', now() - interval '2 hours', 'stopped', false)`,
			[
				JSON.stringify([step("理解需求"), step("确定条件")]),
				JSON.stringify([step("理解需求")]),
				JSON.stringify([step("理解需求"), step("查词")]),
			],
		);
		await owned(
			`insert into search_turn (id, owner_id, root_turn_id, spec) values ('t-keyword', 'u-a', 't-keyword', '{"query":{"conditions":[]}}')`,
		);
		await owned(
			`insert into copilot_message (session_id, role, text, status, activities, searches) values
				('s-1', 'user', '帮我找人', 'done', null, null),
				('s-1', 'assistant', '', 'running', $1, $2),
				('s-1', 'assistant', '已经找到', 'done', null, null)`,
			[
				JSON.stringify([
					{ id: "a", state: "done" },
					{ id: "b", state: "running" },
				]),
				JSON.stringify([{ turnId: "t-running", status: "running" }]),
			],
		);
	});

	test("升级后：每条任务记录配一次已结束的运行，日志逐行变成事件，库通过只读核对", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0006_unified_run",
			"0007_canonical_condition_tree",
			"0008_primitives_hardening",
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(schemaReadyProblem(await checkSchemaReady(client, old)), null);
		assert.deepEqual(
			await owned(
				`select t.kind, t.processed, x.status, x.error, x.subject_id, x.owner_id,
					x.created_at = t.started_at as started, x.finished_at is not null as finished,
					(select jsonb_agg(jsonb_build_array(e.seq, e.type, e.payload) order by e.seq) from run_event e where e.run_id = x.id) as events
				 from task_run t join run x on x.id = t.run_id order by t.id`,
			),
			[
				{
					kind: "derive",
					processed: 5,
					status: "done",
					error: null,
					events: [
						[1, "log", "开始解析"],
						[2, "log", "解析完成"],
						[3, "done", { error: null }],
					],
				},
				{
					kind: "review",
					processed: null,
					status: "failed",
					error: "端点连不上",
					events: [
						[1, "log", "开始整理"],
						[2, "failed", { error: "端点连不上" }],
					],
				},
				{
					kind: "derive",
					processed: 2,
					status: "failed",
					error: "interrupted",
					events: [
						[1, "log", "开始解析"],
						[2, "failed", { error: "interrupted" }],
					],
				},
				{
					kind: "review",
					processed: null,
					status: "failed",
					error: "interrupted",
					events: [[1, "failed", { error: "interrupted" }]],
				},
			].map((row) => ({
				...row,
				subject_id: row.kind,
				owner_id: null,
				started: true,
				finished: true,
			})),
		);
		const columns = await owned<{ column_name: string }>(
			`select column_name from information_schema.columns
			 where table_schema = current_schema() and table_name in ('task_run', 'search_turn')
				and column_name in ('status', 'heartbeat_at', 'finished_at', 'log', 'error', 'attempt', 'attempt_started_at', 'attempt_fault', 'attempt_done')`,
		);
		assert.deepEqual(columns, []);
	});

	test("没理解完的搜索各配一次已结束的运行，带着已有的过程与原因；理解完的原样留着", async () => {
		assert.deepEqual(
			await owned(
				`select t.id, t.spec is not null as settled, jsonb_array_length(t.trace) as trace,
					x.status, x.error, x.owner_id,
					(select jsonb_agg(jsonb_build_array(e.seq, e.type, e.payload) order by e.seq) from run_event e where e.run_id = x.id) as events
				 from search_turn t left join run x on x.kind = 'search_compile' and x.subject_id = t.id
				 order by t.id`,
			),
			[
				{
					id: "t-failed",
					settled: false,
					trace: null,
					status: "failed",
					error: "unreachable",
					owner_id: "u-a",
					events: [
						[1, "step", step("理解需求")],
						[2, "step", step("查词")],
						[3, "failed", { error: "unreachable" }],
					],
				},
				{
					id: "t-keyword",
					settled: true,
					trace: null,
					status: null,
					error: null,
					owner_id: null,
					events: null,
				},
				{
					id: "t-running",
					settled: false,
					trace: null,
					status: "failed",
					error: "interrupted",
					owner_id: "u-a",
					events: [
						[1, "step", step("理解需求")],
						[2, "failed", { error: "interrupted" }],
					],
				},
				{
					id: "t-settled",
					settled: true,
					trace: 2,
					status: null,
					error: null,
					owner_id: null,
					events: null,
				},
				{
					id: "t-stopped",
					settled: false,
					trace: null,
					status: "stopped",
					error: null,
					owner_id: "u-a",
					events: [[1, "stopped", { error: null }]],
				},
			],
		);
	});

	test("回复到一半的助手消息记成没有完成，进行中的步骤与搜索一并收尾，别的消息不动", async () => {
		assert.deepEqual(
			await owned(
				"select role, text, status, activities, searches from copilot_message order by id",
			),
			[
				{
					role: "user",
					text: "帮我找人",
					status: "done",
					activities: null,
					searches: null,
				},
				{
					role: "assistant",
					text: "连接已重置，这一轮未能完成，请重试",
					status: "failed",
					activities: [
						{ id: "a", state: "done" },
						{ id: "b", state: "failed" },
					],
					searches: [{ turnId: "t-running", status: "failed" }],
				},
				{
					role: "assistant",
					text: "已经找到",
					status: "done",
					activities: null,
					searches: null,
				},
			],
		);
	});

	test("新约束：同一对象同时只有一次运行在跑，状态与结束时间、失败原因对得上，过程只记在理解完的搜索上", async () => {
		const start = `insert into run (kind, subject_id, owner_id, lease_until) values ('search_compile', 't-failed', 'u-a', now() + interval '1 minute')`;
		await owned(start);
		await assert.rejects(owned(start), /run_one_active/);
		await assert.rejects(
			owned(
				`insert into run (kind, subject_id, lease_until) values ('copilot', 's-1', now())`,
			),
			/run_state/,
		);
		await assert.rejects(
			owned(
				`insert into run (kind, subject_id, status, finished_at, lease_until) values ('derive', 'derive', 'failed', now(), now())`,
			),
			/run_state/,
		);
		await assert.rejects(
			owned(`update search_turn set trace = '[]' where id = 't-failed'`),
			/search_turn_settled_trace/,
		);
		await owned(
			`insert into run_event (run_id, seq, type, payload) select id, 1, 'step', '{}' from run where status = 'running'`,
		);
		await assert.rejects(
			owned(
				`insert into run_event (run_id, seq, type, payload) select id, 1, 'step', '{}' from run where status = 'running'`,
			),
			/run_event_order/,
		);
	});

	test("运行加了行级安全：发起人只读得到自己的，后台任务的只有管理员读得到，全部范围读全", async () => {
		const mine = [
			"search_compile:3",
			"search_compile:2",
			"search_compile:1",
			"search_compile:1",
		];
		const tasks = ["derive:3", "derive:2", "review:2", "review:1"];
		assert.deepEqual((await runsSeenBy("u-a")).sort(), [...mine].sort());
		assert.deepEqual((await runsSeenBy("u-admin")).sort(), [...tasks].sort());
		assert.deepEqual(
			(await runsSeenBy("*")).sort(),
			[...mine, ...tasks].sort(),
		);
		assert.deepEqual(await runsSeenBy(""), []);
	});
});

describe("0007 搜索条件只存判断树一种形状", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0007 = migrations.filter((one) => one.version < "0007");

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	const saved = async () =>
		Object.fromEntries(
			(
				await client.query<{ id: string; spec: SearchSpec | null }>(
					`select id, spec from "${old.schema}".search_turn order by id`,
				)
			).rows.map((row) => [row.id, row.spec]),
		);
	const save = (id: string, spec: unknown) =>
		client.query(
			`insert into "${old.schema}".search_turn (id, owner_id, root_turn_id, raw_text, spec) values ($1, 'u-a', $1, '合成的一句话', $2)`,
			[id, spec === null ? null : JSON.stringify(spec)],
		);
	const upgrade = (retire = false) =>
		upgradeSearchSpecs(client, {
			table: `"${old.schema}".search_turn`,
			retire,
		});
	const problem = async () =>
		schemaReadyProblem(await checkSchemaReady(client, old));

	const clause = (rated: string, own: string) =>
		`/* 合成 */ exists (select 1 from rating r where r.${rated} = p.${own} and r.stream = :emp_id and r.value = 'emp_id')`;
	const bySql = (where: string, over = {}) => ({
		id: "saved",
		label: "绩效记录",
		mode: "must",
		from: "person",
		where,
		params: { emp_id: "perf" },
		...over,
	});

	test("只剩外层旧写法的当场换好并核对；条件里还有旧写法的不放行，新写入的旧写法直接拒绝", async () => {
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0007 });
		await client.query(
			`insert into "${old.schema}".auth_user (id, name, email, username) values ('u-a', '合成甲', 'u-a@users.invalid', 'u.a')`,
		);
		await save("t-pending", null);
		await save("t-sql", {
			query: { conditions: [bySql(clause('"emp_id"', "EMP_ID"))] },
		});
		await save("t-fields", {
			conditions: [
				{
					about: "experience",
					mode: "exclude",
					what: ["外包"],
					kind: "external",
					off: "user",
				},
				{ about: "experience", mode: "must", what: ["推荐"], minMonths: 24 },
				{ about: "person", mode: "boost", field: "level", atLeast: "P7" },
			],
		});
		assert.deepEqual(await migrateSchema(client, old), [
			"0007_canonical_condition_tree",
			"0008_primitives_hardening",
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(await problem(), LEGACY_SPECS_MESSAGE);
		await assert.rejects(
			save("t-late", { conditions: [bySql("true")] }),
			/search_turn_spec_canonical/,
		);
	});

	test("换不了的条件：默认整批不动并说清是哪条；明说停用才停用，名称、强度、来源和编号都留着", async () => {
		const before = await saved();
		await client.query("begin");
		await client.query(
			`alter table "${old.schema}".search_turn drop constraint search_turn_spec_canonical`,
		);
		await save("t-odd", {
			conditions: [
				bySql("length(p.school) > 4", {
					id: "odd",
					label: "校名很长",
					mode: "boost",
					params: {},
				}),
				bySql("p.school = '合成大学'", {
					id: "kept",
					label: "合成大学",
					params: {},
				}),
			],
		});
		await assert.rejects(upgrade(), /t-odd「校名很长」/);
		assert.deepEqual((await saved())["t-sql"], before["t-sql"]);
		const { retired } = await upgrade(true);
		assert.deepEqual(
			retired.map((one) => [one.turnId, one.label]),
			[["t-odd", "校名很长"]],
		);
		const [odd, kept] = (await saved())["t-odd"]?.conditions ?? [];
		assert.deepEqual(odd, {
			id: "odd",
			label: "校名很长",
			mode: "boost",
			off: "legacy",
			from: "person",
			predicate: { kind: "true" },
		});
		assert.deepEqual(
			[kept?.id, kept?.label, kept?.off],
			["kept", "合成大学", undefined],
		);
		assert.deepEqual(await upgrade(), { changed: 0, retired: [] });
		await client.query("rollback");
	});

	test("按栏位写的旧条件有一项认不出来，整条停用，不少一个取值照用；没有名称的拿取值当名称", async () => {
		const fields = [
			{ about: "experience", mode: "must", what: ["推荐", "字"] },
			{ about: "experience", mode: "must", what: ["搜索"], city: ["合成市"] },
			{ about: "experience", mode: "must", what: ["广告"], minMonths: 1.5 },
			{ about: "person", mode: "boost", field: "recruitment", atLeast: "社招" },
			{ about: "person", mode: "exclude", field: "school", values: ["甲校"] },
		];
		await client.query("begin");
		await client.query(
			`alter table "${old.schema}".search_turn drop constraint search_turn_spec_canonical`,
		);
		await save("t-odd", { conditions: fields });
		const { retired } = await upgrade(true);
		const labels = ["推荐、字", "搜索", "广告", "社招", "甲校"];
		assert.deepEqual(
			retired.map((one) => one.label),
			labels,
		);
		const now = (await saved())["t-odd"]?.conditions ?? [];
		assert.deepEqual(
			now.map((c) => [c.label, c.mode, c.off, c.predicate.kind]),
			labels.map((label, i) => [label, fields[i]?.mode, "legacy", "true"]),
		);
		await client.query("rollback");
	});

	test("换成判断树：旧工号列换成人员编号，同名的参数和文字不动；再跑一次没有可换的，库放行", async () => {
		assert.deepEqual(await upgrade(), { changed: 2, retired: [] });
		assert.deepEqual(await upgrade(), { changed: 0, retired: [] });
		const now = await saved();
		const read = await parseWhereToPredicate(
			clause("person_id", "person_id"),
			{ emp_id: "perf" },
			{ from: "person" },
		);
		assert.ok(read.ok);
		assert.equal(now["t-pending"], null);
		assert.deepEqual(now["t-sql"]?.conditions, [
			{
				id: "saved",
				label: "绩效记录",
				mode: "must",
				from: "person",
				predicate: read.predicate,
			},
		]);
		assert.deepEqual(
			now["t-fields"]?.conditions.map((c) => ({
				mode: c.mode,
				off: c.off,
				minMonths: c.from === "experience" ? c.minMonths : undefined,
				key: predicateKey(c.predicate),
			})),
			[
				{ what: ["外包"], kind: "external", mode: "exclude", off: "user" },
				{ what: ["推荐"], mode: "must", minMonths: 24 },
			]
				.map((fields) => experienceCondition(fields as ExperienceFields))
				.concat(
					personCondition({ mode: "boost", field: "level", atLeast: "P7" }),
				)
				.map((c) => ({
					mode: c?.mode,
					off: c?.off,
					minMonths: c?.from === "experience" ? c.minMonths : undefined,
					key: c && predicateKey(c.predicate),
				})),
		);
		await client.query(
			`alter table "${old.schema}".search_turn validate constraint search_turn_spec_canonical`,
		);
		assert.equal(await problem(), null);
	});
});

describe("0008 联系日统一、确认与幂等、消息状态与审计入口收紧", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0008 = migrations.filter((one) => one.version < "0008");

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	async function owned<T extends Record<string, unknown>>(query: string) {
		await client.query(`set search_path to "${old.schema}"`);
		try {
			return (await client.query<T>(query)).rows;
		} finally {
			await client.query("reset search_path");
		}
	}

	test("升级前：填了和没填联系日期的记录都在库里", async () => {
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0008 });
		await owned(`
			insert into auth_user (id, name, email, username) values
				('u-a', '合成甲', 'u-a@users.invalid', 'u.a');
			insert into person (person_id, is_employee) values ('P1', false), ('P2', false);
			insert into person_touch (person_id, author_id, touched_at, notes, created_at) values
				('P1', 'u-a', '2026-01-05', '填了日期', '2026-01-09 12:00'),
				('P1', 'u-a', null, '没填日期', '2026-01-08 12:00');
			insert into operation_commit (idempotency_key, actor_id, receipts) values ('copilot:旧', 'u-a', '[]');
			insert into copilot_session (id, owner_id, title) values
				('00000000-0000-4000-8000-000000000001', 'u-a', '合成对话');
			insert into copilot_message (session_id, role, status, text, proposal) values
				('00000000-0000-4000-8000-000000000001', 'user', 'done', '记一下', null),
				('00000000-0000-4000-8000-000000000001', 'assistant', 'done', '请确认',
					'{"operations":[],"previews":[],"ambiguous":[]}');
			insert into copilot_message (session_id, role, status, text, activities, searches) values
				('00000000-0000-4000-8000-000000000001', 'assistant', 'running', '说到一半',
					'[{"id":"a","label":"查看寻访清单","state":"running"}]', '[{"turnId":"t-1","title":"合成","status":"running"}]');
			insert into audit_event (user_id, action, text, person_ids, account_id, channel) values
				('u-a', 'search', '推荐系统', null, null, null),
				('u-a', 'talent-add', null, array['P1'], null, null),
				('u-a', 'request-derive', null, null, null, null),
				('u-a', 'workspace-op', '登记联系 1 人', null, null, 'copilot'),
				(null, 'disable-account', null, null, 'u-a', 'system'),
				(null, 'derive-read', null, array['P1'], null, null);
		`);
	});

	test("升级后：登记日取自登记时刻，此后默认当天，库通过只读核对", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0008_primitives_hardening",
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(schemaReadyProblem(await checkSchemaReady(client, old)), null);
		assert.deepEqual(
			await owned(
				"select notes, touched_at::text, recorded_day::text from person_touch order by id",
			),
			[
				{
					notes: "填了日期",
					touched_at: "2026-01-05",
					recorded_day: "2026-01-09",
				},
				{ notes: "没填日期", touched_at: null, recorded_day: "2026-01-08" },
			],
		);
		assert.deepEqual(
			await owned(
				"insert into person_touch (person_id, notes) values ('P2', '新登记') returning recorded_day = current_date as today",
			),
			[{ today: true }],
		);
	});

	test("升级后：旧回执的操作指纹留空、新写入必须带；旧提议没有预检指纹", async () => {
		assert.deepEqual(
			await owned("select idempotency_key, ops_hash from operation_commit"),
			[{ idempotency_key: "copilot:旧", ops_hash: "" }],
		);
		await assert.rejects(
			owned(
				"insert into operation_commit (idempotency_key, actor_id, receipts) values ('新', 'u-a', '[]')",
			),
			/ops_hash/,
		);
		assert.deepEqual(
			await owned(
				"select proposal from copilot_message where text <> '说到一半' order by id",
			),
			[
				{ proposal: null },
				{
					proposal: {
						ambiguous: [],
						digest: null,
						operations: [],
						previews: [],
					},
				},
			],
		);
	});

	test("升级后：漏记入口的审计补成页面，已有的不动；此后没有入口的写不进来", async () => {
		assert.deepEqual(
			await owned("select action, channel from audit_event order by id"),
			[
				{ action: "search", channel: "ui" },
				{ action: "talent-add", channel: "ui" },
				{ action: "request-derive", channel: "ui" },
				{ action: "workspace-op", channel: "copilot" },
				{ action: "disable-account", channel: "system" },
				{ action: "derive-read", channel: null },
			],
		);
		await assert.rejects(
			owned(
				"insert into audit_event (user_id, action, text) values ('u-a', 'search', '算法')",
			),
			/audit_event_actor_subject_v4/,
		);
		await owned(
			"insert into audit_event (user_id, action, person_ids, channel) values ('u-a', 'talent-link', array['P1'], 'system')",
		);
	});

	test("升级后：消息只存定稿，还标着回复中的改记为没有完成", async () => {
		assert.deepEqual(
			await owned(
				"select status, activities, searches from copilot_message where text = '说到一半'",
			),
			[
				{
					status: "failed",
					activities: [{ id: "a", label: "查看寻访清单", state: "failed" }],
					searches: [{ turnId: "t-1", title: "合成", status: "failed" }],
				},
			],
		);
		await assert.rejects(
			owned("update copilot_message set status = 'running'"),
			/copilot_message_status_2/,
		);
	});
});

describe("0009 「空值当空文本比」的旧标记换成否定判断统一的「没填的也算」", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0009 = migrations.filter((one) => one.version < "0009");

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	const like = (pattern: string, negated: boolean, over = {}) => ({
		kind: "like",
		col: "title",
		pattern,
		caseInsensitive: true,
		...(negated && { negated: true }),
		coalesceBlank: true,
		...over,
	});
	const titled = (predicate: unknown, over = {}) => ({
		id: "one",
		label: "岗位",
		mode: "must",
		from: "experience",
		predicate,
		...over,
	});
	/** 旧树，与它当时执行的 SQL。 */
	const FORMER = ["%实习%", "%", "%%", "", "实习", "实习\\%"].flatMap(
		(pattern) =>
			[true, false].map((negated) => ({
				tree: like(pattern, negated),
				sql: `coalesce(e.title, '') ${negated ? "not " : ""}ilike '${pattern}'`,
			})),
	);
	const nested = titled(
		{
			kind: "and",
			items: [
				{ kind: "compare", col: "kind", op: "=", value: "external" },
				{
					kind: "or",
					items: [
						like("%实习%", true),
						{
							kind: "exists",
							relation: "experience",
							where: { kind: "not", item: like("%外包%", false, { up: 1 }) },
						},
					],
				},
			],
		},
		{ id: "two", off: "user", minMonths: 12 },
	);
	const plain = {
		conditions: [
			titled(
				{ kind: "like", col: "title", pattern: "coalesceBlank", negated: true },
				{ label: "coalesceBlank" },
			),
		],
	};
	const legacy = { conditions: [{ about: "experience", what: ["推荐"] }] };

	const saved = async () =>
		new Map(
			(
				await client.query<{ id: string; spec: SearchSpec | null }>(
					`select id, spec from "${old.schema}".search_turn`,
				)
			).rows.map((row) => [row.id, row.spec]),
		);

	test("升级前：带旧标记的、没带的、还没转换的旧格式与还没理解完的搜索都在库里", async () => {
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0009 });
		const table = `"${old.schema}".search_turn`;
		await client.query(
			`insert into "${old.schema}".auth_user (id, name, email, username) values ('u-a', '合成甲', 'u-a@users.invalid', 'u.a')`,
		);
		const { rows } = await client.query<{ definition: string }>(
			`select pg_get_constraintdef(oid) as definition from pg_constraint
			 where conrelid = '${table}'::regclass and conname = 'search_turn_spec_canonical'`,
		);
		await client.query(
			`alter table ${table} drop constraint search_turn_spec_canonical`,
		);
		for (const [id, spec] of Object.entries({
			former: { conditions: FORMER.map(({ tree }) => titled(tree)) },
			nested: { conditions: [titled({ kind: "true" }), nested] },
			plain,
			legacy,
			pending: null,
		}))
			await client.query(
				`insert into ${table} (id, owner_id, root_turn_id, raw_text, spec) values ($1, 'u-a', $1, '合成的一句话', $2)`,
				[id, spec && JSON.stringify(spec)],
			);
		await client.query(
			`alter table ${table} add constraint search_turn_spec_canonical ${rows[0]?.definition} not valid`,
		);
	});

	test("升级后：一处旧标记都不剩，换出来的条件都合规；没带旧标记的一字不动", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0009_search_conclusion_hardening",
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		const { rows } = await client.query<{ left: number }>(
			`select count(*)::int as left from "${old.schema}".search_turn
			 where jsonb_path_exists(spec, '$.**.coalesceBlank')`,
		);
		assert.deepEqual(rows, [{ left: 0 }]);
		const now = await saved();
		assert.deepEqual(now.get("plain"), plain);
		assert.deepEqual(now.get("legacy"), legacy);
		assert.equal(now.get("pending"), null);
		for (const id of ["former", "nested"])
			for (const c of now.get(id)?.conditions ?? [])
				assert.ok(predicateSchema.safeParse(c.predicate).success, c.id);

		const kept = { kind: "like", col: "title", caseInsensitive: true };
		assert.deepEqual(now.get("nested"), {
			conditions: [
				titled({ kind: "true" }),
				titled(
					{
						kind: "and",
						items: [
							{ kind: "compare", col: "kind", op: "=", value: "external" },
							{
								kind: "or",
								items: [
									{
										...kept,
										pattern: "%实习%",
										negated: true,
										includeNull: true,
									},
									{
										kind: "exists",
										relation: "experience",
										where: {
											kind: "not",
											item: {
												kind: "not",
												item: {
													...kept,
													up: 1,
													pattern: "%外包%",
													negated: true,
													includeNull: true,
												},
											},
										},
									},
								],
							},
						],
					},
					{ id: "two", off: "user", minMonths: 12 },
				),
			],
		});
	});

	test("换出来的条件与当时执行的 SQL 逐行结果一致，没填的也一样", async () => {
		const conditions = (await saved()).get("former")?.conditions ?? [];
		assert.equal(conditions.length, FORMER.length);
		for (const [i, c] of conditions.entries()) {
			const compiled = compilePredicate(c.predicate, {
				from: "experience",
				seeks: false,
			});
			assert.ok(compiled.ok);
			const now = dialect.sqlToQuery(compiled.sql);
			const { rows } = await client.query<{ differ: number }>(
				`select count(*) filter (where (${FORMER[i]?.sql}) is distinct from (${now.sql}))::int as differ
				 from (values ('增长实习生'), ('实习'), ('实习%'), ('运营'), (null)) e(title)`,
				now.params,
			);
			assert.deepEqual(rows, [{ differ: 0 }], FORMER[i]?.sql ?? "");
		}
	});
});

describe("0010 核验读得到的文字全部搜得到", () => {
	const old = { schema: tempSchema(), catalog: "" };
	old.catalog = catalogOf(old.schema);
	const client = new Client({ connectionString: base });
	const before0010 = migrations.filter((one) => one.version < "0010");
	/** 命中即排除、没写看哪几处的旧条件：默认限制在执行时才推导，升级不去改它。 */
	const SPEC = {
		conditions: [
			{
				id: "one",
				label: "外卖",
				mode: "exclude",
				from: "experience",
				seek: { patterns: ["外卖"] },
				predicate: TRUE,
			},
		],
	};

	after(async () => {
		await client.query(
			`drop schema if exists "${old.catalog}", "${old.schema}" cascade`,
		);
		await client.end();
	});

	async function owned<T extends Record<string, unknown>>(
		query: string,
		params: unknown[] = [],
	) {
		await client.query(`set search_path to "${old.schema}"`);
		try {
			return (await client.query<T>(query, params)).rows;
		} finally {
			await client.query("reset search_path");
		}
	}

	type FingerprintRow = {
		id: number;
		extract_applied: string | null;
		align_applied: string | null;
		content: string;
	};
	const asked = <T extends Record<string, unknown>>(query: SQL) => {
		const { sql: text, params } = dialect.sqlToQuery(query);
		return owned<T>(text, params);
	};
	const LEGACY_CONTENT = sql`md5(e.content_key || E'\\x1f' || coalesce(e.extract_applied, '') || E'\\x1f' || e.seq_inferred_l1 || E'\\x1f' || e.seq_inferred_l2)`;
	const fingerprints = () =>
		asked<FingerprintRow>(sql`
			select e.id, e.extract_applied, e.align_applied, ${SEGMENT_CONTENT} as content
			from experience e order by e.id`);
	const CRITERION = "本人做过定价";
	const RUBRIC = "assess-v6:合成规约";
	/** 按检索取结论的同一个键去找：找得到才算没有失配。 */
	const verdicts = () =>
		asked(sql`
			select e.id, v.output from experience e
			join conclusion v on v.kind = 'assess' and v.fn_version = ${RUBRIC}
				and v.input_key = ${verdictKeySql(CRITERION)}
			order by e.id`);
	const VERDICT = {
		verdict: "fit",
		score: 90,
		quote: "负责外卖定价",
		reason: "做过定价",
	};
	const STALE_UNFIT = {
		verdict: "unfit",
		score: null,
		quote: null,
		reason: "旧核验看不到路径外的部门名",
	};
	let before: {
		id: number;
		extract_applied: string | null;
		align_applied: string | null;
		content: string;
	}[] = [];

	const LONG = "负责外卖定价的长原文".repeat(400);

	test("升级前：解析过的只剩岗位与技能，没解析的有原文，刚同步的一条都没有", async () => {
		await client.connect();
		await migrateSchema(client, { ...old, migrations: before0010 });
		await owned(`
			insert into auth_user (id, name, email, username) values ('u-a', '合成甲', 'u-a@users.invalid', 'u.a');
			insert into person (person_id, is_employee) values ('P1', true);
			insert into profile_source (id, person_id, source_kind, visibility, org_path, active, captured_day, name)
				values ('S1', 'P1', 'hris', 'org', '合成集团', true, '2026-01-01', '合成甲');
			insert into experience (source_id, person_id, kind, unemployed, start_date, company, department, department_path,
				title, seq_l1, seq_l2, seq_l3, description, months, extract_applied, align_applied) values
				('S1', 'P1', 'internal', false, '2024-01-01', '', '外卖运营部', '合成集团>外卖运营部', '运营经理', '运营', '', '商家', '', 12, 'extract-v1:甲', 'align-v1:甲'),
				('S1', 'P1', 'internal', false, '2023-01-01', '', '定价部', '', '', '', '', '', '', 12, 'extract-v1:甲', 'align-v1:甲'),
				('S1', 'P1', 'external', false, '2022-01-01', '合成科技', '', '', '算法工程师', '', '', '', '负责外卖定价', 12, 'extract-v1:甲', 'align-v1:甲'),
				('S1', 'P1', 'external', false, '2021-01-01', '合成科技', '', '', '算法工程师', '', '', '', '没解析的原文', 12, 'text', null),
				('S1', 'P1', 'external', false, '2020-01-01', '', '', '', '产品经理', '', '', '', '', 12, null, null),
				('S1', 'P1', 'external', true, '2019-01-01', '', '', '', '待业', '', '', '', '', 12, 'extract-v1:甲', 'align-v1:甲'),
				('S1', 'P1', 'internal', false, '2018-01-01', '', '外卖组', '合成集团>业务中心', '', '', '', '', '', 12, null, null),
				('S1', 'P1', 'internal', false, '2017-01-01', '', '外卖组', '合成集团>外卖组>一组', '', '', '', '', '', 12, null, null),
				('S1', 'P1', 'internal', false, '2016-01-01', '', '', '合成集团>业务中心', '', '', '', '', '', 12, null, null),
				('S1', 'P1', 'external', false, '2015-01-01', '', '', '', '', '', '', '', '${LONG}', 12, 'text', null),
				('S1', 'P1', 'external', false, '2014-01-01', '原文同名公司', '', '', '', '', '', '', '原文同名公司', 12, 'text', null);
			insert into term (word, canonical, reviewed_at) values ('历史词', '历史词', now());
			insert into phrase (text) values ('运营 · 商家｜运营经理'), ('算法工程师'), ('动态定价'), ('没解析的原文'), ('${LONG}'), ('原文同名公司');
			insert into experience_phrase (experience_id, route, phrase_id, engagement)
				select r.id, r.route, p.id, r.engagement from (values
					(1, 'role', '运营 · 商家｜运营经理', null),
					(3, 'title', '算法工程师', null), (3, 'skill', '动态定价', '主导'),
					(4, 'title', '算法工程师', null), (4, 'description', '没解析的原文', null),
					(10, 'description', '${LONG}', null), (11, 'description', '原文同名公司', null)
				) r(id, route, text, engagement) join phrase p on p.text = r.text;
			update experience set seq_inferred_l1 = '技术', seq_inferred_l2 = '算法' where id = 3;
		`);
		await asked(sql`
			insert into conclusion (kind, fn_version, input_key, output)
			select 'assess', ${RUBRIC}, split_part(${verdictKeySql(CRITERION)}, ':', 1) || ':' || ${LEGACY_CONTENT}, ${JSON.stringify(VERDICT)}::jsonb
			from experience e where e.id = 3`);
		await asked(sql`
			insert into conclusion (kind, fn_version, input_key, output)
			select 'assess', ${RUBRIC}, split_part(${verdictKeySql(CRITERION)}, ':', 1) || ':' || ${LEGACY_CONTENT}, ${JSON.stringify(STALE_UNFIT)}::jsonb
			from experience e where e.id = 7`);
		assert.deepEqual(await verdicts(), [{ id: 3, output: VERDICT }]);
		await owned(
			"insert into search_turn (id, owner_id, root_turn_id, raw_text, spec) values ('t', 'u-a', 't', '合成的一句话', $1)",
			[JSON.stringify(SPEC)],
		);
		before = await asked<FingerprintRow>(sql`
			select e.id, e.extract_applied, e.align_applied, ${LEGACY_CONTENT} as content
			from experience e order by e.id`);
	});

	test("升级后：每段都有自己登记的全部短文字，与现在写入的规则一字不差；技能与投入档不动", async () => {
		assert.deepEqual(await migrateSchema(client, old), [
			"0010_unified_experience_routes",
			"0011_copilot_message_refs",
			"0012_search_turn_terms",
			"0013_run_visible_private",
		]);
		assert.equal(schemaReadyProblem(await checkSchemaReady(client, old)), null);
		const rows = await owned<RegisteredRow>(
			`select ${REGISTERED_COLUMNS.join(",")} from experience order by id`,
		);
		const links = await owned<{
			id: number;
			route: string;
			text: string;
			engagement: string | null;
		}>(
			`select ep.experience_id as id, ep.route, p.text, ep.engagement
			 from experience_phrase ep join phrase p on p.id = ep.phrase_id`,
		);
		const listed = (id: number, route: string, text: string, by: unknown) =>
			JSON.stringify([id, route, text, by]);
		assert.deepEqual(
			links.map((l) => listed(l.id, l.route, l.text, l.engagement)).sort(),
			[
				...registeredLinks(rows).map((l) =>
					listed(l.experienceId, l.route, l.text, l.engagement),
				),
				listed(3, "skill", "动态定价", "主导"),
			].sort(),
		);
		assert.deepEqual(
			links
				.filter((l) => l.id === 3 && l.route !== "skill")
				.map((l) => l.text)
				.sort(),
			["合成科技", "算法工程师"].sort(),
		);
		assert.ok(!links.some((l) => l.id === 6), "待业的段仍没有说法");
		assert.deepEqual(
			links
				.filter((l) => l.route === "department" && l.id > 6)
				.sort((a, b) => a.id - b.id)
				.map((l) => l.text),
			["合成集团>业务中心>外卖组", "合成集团>外卖组>一组", "合成集团>业务中心"],
			"部门名不在路径上时接在末段",
		);
	});

	test("升级后：简历原文撤出说法表，留在经历行里；没有经历指着的说法一并清掉", async () => {
		const phrases = (
			await owned<{ text: string }>("select text from phrase order by text")
		).map((row) => row.text);
		assert.ok(!phrases.includes("没解析的原文"));
		assert.ok(!phrases.includes(LONG));
		assert.ok(phrases.includes("原文同名公司"), "公司名还指着的说法留下");
		assert.deepEqual(
			await owned(
				"select from phrase p where not exists (select from experience_phrase ep where ep.phrase_id = p.id)",
			),
			[],
		);
		assert.deepEqual(
			await owned(
				"select description from experience where id in (4, 10) order by id",
			),
			[{ description: "没解析的原文" }, { description: LONG }],
		);
		await assert.rejects(
			owned(
				"insert into experience_phrase (experience_id, route, phrase_id) select 4, 'description', id from phrase limit 1",
			),
			/experience_phrase_route_valid_9/,
		);
	});

	test("升级后：送审文字未变的段指纹不变、旧结论照样有效；补入路径外部门名的段旧不符结论精准失配", async () => {
		const after = await fingerprints();
		assert.deepEqual(
			after.filter((row) => row.id !== 7),
			before.filter((row) => row.id !== 7),
			"其余经历指纹与升级前一致",
		);
		assert.notEqual(
			after.find((row) => row.id === 7)?.content,
			before.find((row) => row.id === 7)?.content,
			"补入路径外部门名的经历指纹变化，不再复用看不到该部门名的旧不符结论",
		);
		assert.deepEqual(await verdicts(), [{ id: 3, output: VERDICT }]);
	});

	test("升级后：搜索记录里的条件一字不动，历史词条保守标为非模型起名", async () => {
		assert.deepEqual(await owned("select spec from search_turn"), [
			{ spec: SPEC },
		]);
		assert.deepEqual(
			await owned("select word, coined from term where word = '历史词'"),
			[{ word: "历史词", coined: false }],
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
