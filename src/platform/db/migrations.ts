import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableConfig } from "drizzle-orm/pg-core";
import type { ClientBase } from "pg";
import { staleModuleViews, staleModuleViewsMessage } from "./module-views";
import { SCOPED_TABLES } from "./schema";

export const READER_ROLE = "talent_reader";
export const QUERY_ROLE = "talent_query";

export type Migration = { version: string; checksum: string; sql: string };

/** 库的 schema 与检索目录 schema；测试的临时库用另一对名字跑同一批迁移。 */
export type SchemaTarget = { schema: string; catalog: string };

export type MigrateOptions = SchemaTarget & {
	/** 关掉后不建角色、不加成员关系，交给数据库管理员；迁移账号只需是对象属主。 */
	provisionRoles?: boolean;
	migrations?: readonly Migration[];
};

export type SchemaReport = {
	pending: string[];
	/** 已执行、但登记的校验和与代码里的文件不一致。 */
	mismatched: string[];
	staleViews: string[];
	/** 行级安全没开、读取策略缺失或没有条件的表（表.策略）。 */
	unprotected: string[];
	missingRoles: string[];
	/** 搜索记录里还有没换成判断树的旧条件。 */
	legacySpecs: boolean;
};

type Connection = Pick<ClientBase, "query">;

const FILE = /^(\d{4}_[a-z0-9_]+)\.sql$/;
const CATALOG_SLOT = "{{catalog}}";
const DERIVED_MARK = "-- @derived";
const LEDGER = "schema_migrations";

let bundled: readonly Migration[] | null = null;

const FIRST_MIGRATION = "0001_initial.sql";
const LEVELS_UP = 5;

/** 迁移文件随代码发布：从这个模块所在的目录逐级往上找，源码与构建产物都找得到，与从哪个目录启动无关。 */
export function resolveMigrationsDir(
	fromUrl: string = import.meta.url,
	cwd: string = process.cwd(),
): string {
	if (fromUrl.startsWith("file:")) {
		let at = dirname(fileURLToPath(fromUrl));
		for (let up = 0; up <= LEVELS_UP; up++, at = dirname(at)) {
			const dir = join(at, "migrations");
			if (existsSync(join(dir, FIRST_MIGRATION))) return dir;
		}
	}
	return resolve(cwd, "migrations");
}

export function readMigrations(): readonly Migration[] {
	bundled ??= loadMigrations(resolveMigrationsDir());
	return bundled;
}

function loadMigrations(dir: string): Migration[] {
	const migrations = readdirSync(dir)
		.sort()
		.flatMap((file) => {
			const version = FILE.exec(file)?.[1];
			if (!version) return [];
			const sql = readFileSync(join(dir, file), "utf8");
			const checksum = createHash("sha256").update(sql).digest("hex");
			return [{ version, checksum, sql }];
		});
	if (migrations.length === 0) throw new Error(`${dir} 里没有迁移文件`);
	const numbers = migrations.map((one) => one.version.slice(0, 4));
	if (new Set(numbers).size !== numbers.length)
		throw new Error("迁移文件的四位序号有重复");
	return migrations;
}

function quoted(name: string): string {
	if (!/^[a-z_][a-z0-9_]*$/.test(name))
		throw new Error(`不是合法的 schema 名：${name}`);
	return `"${name}"`;
}

function statements(sql: string, catalog: string): string {
	return sql.replaceAll(CATALOG_SLOT, quoted(catalog));
}

async function inTransaction<T>(
	client: Connection,
	work: () => Promise<T>,
): Promise<T> {
	await client.query("begin");
	try {
		const result = await work();
		await client.query("commit");
		return result;
	} catch (error) {
		await client.query("rollback").catch(() => {});
		throw error;
	}
}

/** 角色是整个数据库集群共有的：建角色单开一个短事务并全局加锁，不让并行建库的测试互相等到各自的迁移结束。 */
async function provisionRoleSet(client: Connection): Promise<void> {
	const provision = inTransaction(client, async () => {
		await client.query(
			"select pg_advisory_xact_lock(hashtext('talent_roles'))",
		);
		for (const role of [READER_ROLE, QUERY_ROLE]) {
			await client.query(`do $$ begin
				if not exists (select from pg_roles where rolname = '${role}') then
					create role ${role} nologin noinherit nosuperuser nocreatedb nocreaterole;
				end if;
			end $$`);
			const { rows } = await client.query<{ settable: boolean }>(
				`select pg_has_role(current_user, '${role}', 'SET') as settable`,
			);
			if (!rows[0]?.settable)
				await client.query(`grant ${role} to current_user`);
		}
	});
	await provision.catch((error: unknown) => {
		throw new Error(
			`建只读角色 ${READER_ROLE}、${QUERY_ROLE} 失败（${error instanceof Error ? error.message : String(error)}）：请换有建角色权限的账号运行；或由管理员建好这两个角色并授权给本账号后，加 --no-roles 再运行`,
			{ cause: error },
		);
	});
}

/**
 * 每次迁移后重新授权，新建的表与视图随之可读，不再依赖默认权限。
 * 给自己名下的对象授权不需要建角色权限，角色由管理员代建时同样生效。
 */
async function grantReads(
	client: Connection,
	{ schema, catalog }: SchemaTarget,
): Promise<void> {
	const { rows } = await client.query<{ rolname: string }>(
		"select rolname from pg_roles where rolname = any($1::text[])",
		[[READER_ROLE, QUERY_ROLE]],
	);
	const existing = new Set(rows.map((row) => row.rolname));
	for (const [role, readable] of [
		[READER_ROLE, [schema, catalog]],
		[QUERY_ROLE, [catalog]],
	] as const) {
		if (!existing.has(role)) continue;
		const schemas = readable.map(quoted).join(", ");
		await client.query(`grant usage on schema ${schemas} to ${role}`);
		await client.query(
			`grant select on all tables in schema ${schemas} to ${role}`,
		);
	}
}

/** 在一个事务里持有该 schema 的迁移锁，并把未限定名字的对象都落在它里面。 */
async function inSchema<T>(
	client: Connection,
	{ schema, catalog }: SchemaTarget,
	work: () => Promise<T>,
): Promise<T> {
	return inTransaction(client, async () => {
		await client.query(
			"select pg_advisory_xact_lock(hashtext('talent_migrate:' || $1))",
			[schema],
		);
		for (const name of [schema, catalog]) {
			const { rows } = await client.query<{ present: boolean }>(
				"select to_regnamespace(quote_ident($1)) is not null as present",
				[name],
			);
			if (!rows[0]?.present)
				await client.query(`create schema ${quoted(name)}`);
		}
		await client.query(`set local search_path to ${quoted(schema)}`);
		await client.query(`create table if not exists ${LEDGER} (
			version text primary key,
			checksum text not null,
			applied_at timestamptz not null default now()
		)`);
		return work();
	});
}

async function appliedChecksums(
	client: Connection,
): Promise<Map<string, string>> {
	const { rows } = await client.query<{ version: string; checksum: string }>(
		`select version, checksum from ${LEDGER}`,
	);
	return new Map(rows.map((row) => [row.version, row.checksum]));
}

function editedAfterApply(
	applied: ReadonlyMap<string, string>,
	migrations: readonly Migration[],
): string[] {
	return migrations
		.filter((one) => {
			const recorded = applied.get(one.version);
			return recorded !== undefined && recorded !== one.checksum;
		})
		.map((one) => one.version);
}

const EDITED_HINT =
	"迁移文件执行后不能再改：请还原文件，要改结构另写一个新迁移";

async function tableExists(client: Connection, table: string) {
	const { rows } = await client.query<{ present: boolean }>(
		"select to_regclass($1) is not null as present",
		[`"${table}"`],
	);
	return rows[0]?.present === true;
}

async function run(
	client: Connection,
	migration: Migration,
	sql: string,
	catalog: string,
) {
	try {
		await client.query(statements(sql, catalog));
	} catch (error) {
		throw new Error(
			`迁移 ${migration.version} 执行失败：${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
}

async function record(client: Connection, migration: Migration) {
	await client.query(
		`insert into ${LEDGER} (version, checksum) values ($1, $2)`,
		[migration.version, migration.checksum],
	);
}

/**
 * 按序号执行还没执行过的迁移并登记，返回本次执行的版本。须传入不在事务中的连接。
 * 全部迁移在一个事务里：任何一步失败，库停在迁移前的样子。
 */
export async function migrateSchema(
	client: Connection,
	{
		provisionRoles = true,
		migrations = readMigrations(),
		...target
	}: MigrateOptions,
): Promise<string[]> {
	if (provisionRoles) await provisionRoleSet(client);
	return inSchema(client, target, async () => {
		const applied = await appliedChecksums(client);
		if (applied.size === 0 && (await tableExists(client, "person")))
			throw new Error(
				`${target.schema} 里的表是此前用 db:push 建的，还没有迁移记录：请运行 bun run db:migrate --baseline`,
			);
		const edited = editedAfterApply(applied, migrations);
		if (edited.length > 0) throw new Error(mismatchedMigrationsMessage(edited));
		const latest = [...applied.keys()].sort().at(-1);
		const pending = migrations.filter((one) => !applied.has(one.version));
		const skipped = pending.filter((one) => latest && one.version < latest);
		if (skipped.length > 0)
			throw new Error(
				`迁移 ${skipped.map((one) => one.version).join("、")} 排在已执行的 ${latest} 之前却没有执行过：新迁移的序号必须最大`,
			);
		for (const migration of pending) {
			await run(client, migration, migration.sql, target.catalog);
			await record(client, migration);
		}
		await grantReads(client, target);
		return pending.map((one) => one.version);
	});
}

type Shape = { kind: string; table: string; name: string; definition: string };

/** 表的列、约束、索引与行级安全开关；须在 search_path 指向该 schema 时调用，定义里的同库表名才不带限定。 */
async function tableShapes(
	client: Connection,
	schema: string,
): Promise<Shape[]> {
	const { rows } = await client.query<Shape>(
		`with tables as (
			select c.oid, c.relname, c.relrowsecurity from pg_class c
			where c.relnamespace = to_regnamespace(quote_ident($1)) and c.relkind = 'r' and c.relname <> '${LEDGER}'
		)
		select 'column' as kind, t.relname as "table", a.attname as name,
			format_type(a.atttypid, a.atttypmod)
				|| case when a.attnotnull then ' not null' else '' end
				|| case a.attidentity when 'a' then ' identity always' when 'd' then ' identity by default' else '' end
				|| case when d.adbin is null then ''
					else case when a.attgenerated <> '' then ' generated as ' else ' default ' end
						|| pg_get_expr(d.adbin, d.adrelid) end as definition
		from tables t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
		left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
		union all
		select 'constraint', t.relname, k.conname, pg_get_constraintdef(k.oid)
		from tables t join pg_constraint k on k.conrelid = t.oid and k.contype <> 'n'
		union all
		select 'index', t.relname, i.relname,
			replace(pg_get_indexdef(x.indexrelid), ' ON ' || quote_ident($1) || '.', ' ON ')
		from tables t join pg_index x on x.indrelid = t.oid join pg_class i on i.oid = x.indexrelid
		where not exists (select from pg_constraint k where k.conindid = x.indexrelid)
		union all
		select 'row security', t.relname, '', t.relrowsecurity::text from tables t`,
		[schema],
	);
	return rows;
}

/** 把初始迁移完整建进一对临时 schema，与现有的表逐项比对；只比初始迁移定义的表，库里另有的表不管。 */
async function driftFromInitial(
	client: Connection,
	target: SchemaTarget,
	initial: Migration,
): Promise<string[]> {
	const shadow = {
		schema: `${target.schema}_baseline`,
		catalog: `${target.schema}_baseline_cat`,
	};
	const names = `${quoted(shadow.schema)}, ${quoted(shadow.catalog)}`;
	await client.query(`create schema ${quoted(shadow.schema)}`);
	await client.query(`create schema ${quoted(shadow.catalog)}`);
	await client.query(`set local search_path to ${quoted(shadow.schema)}`);
	await run(client, initial, initial.sql, shadow.catalog);
	const expected = await tableShapes(client, shadow.schema);
	await client.query(`drop schema ${names} cascade`);
	await client.query(`set local search_path to ${quoted(target.schema)}`);
	const actual = await tableShapes(client, target.schema);

	const key = (shape: Shape) => `${shape.kind} ${shape.table}.${shape.name}`;
	const known = new Set(expected.map((shape) => shape.table));
	const found = new Map(
		actual
			.filter((shape) => known.has(shape.table))
			.map((shape) => [key(shape), shape.definition]),
	);
	const wanted = new Map(
		expected.map((shape) => [key(shape), shape.definition]),
	);
	return [
		...[...wanted].flatMap(([name, definition]) => {
			const have = found.get(name);
			if (have === undefined) return [`缺少 ${name}：${definition}`];
			return have === definition
				? []
				: [`${name} 不一致：库里是 ${have}，应为 ${definition}`];
		}),
		...[...found.keys()]
			.filter((name) => !wanted.has(name))
			.map((name) => `多出 ${name}`),
	];
}

/**
 * 给此前用 db:push 建好的库登记初始迁移：表原样保留，视图与读取策略按初始迁移重建，
 * 核对表结构与初始迁移逐项一致后才登记，随后照常执行后续迁移。返回执行的后续迁移版本。
 */
export async function baselineSchema(
	client: Connection,
	{
		provisionRoles = true,
		migrations = readMigrations(),
		...target
	}: MigrateOptions,
): Promise<string[]> {
	const initial = migrations[0];
	if (!initial) throw new Error("没有初始迁移");
	const mark = initial.sql.indexOf(DERIVED_MARK);
	if (mark < 0) throw new Error(`${initial.version} 缺少 ${DERIVED_MARK} 标记`);
	const derived = initial.sql.slice(mark);

	if (provisionRoles) await provisionRoleSet(client);
	await inSchema(client, target, async () => {
		if ((await appliedChecksums(client)).size > 0)
			throw new Error(
				"这个库已有迁移记录，不需要 --baseline，直接运行 bun run db:migrate",
			);
		const tables = [
			...initial.sql.slice(0, mark).matchAll(/^CREATE TABLE "(\w+)"/gm),
		].map((match) => match[1] as string);
		const missing: string[] = [];
		for (const table of tables)
			if (!(await tableExists(client, table))) missing.push(table);
		if (missing.length > 0)
			throw new Error(
				missing.length === tables.length
					? `${target.schema} 里还没有表：空库不需要 --baseline，直接运行 bun run db:migrate`
					: `${target.schema} 缺少表 ${missing.join("、")}：请先用升级前的版本把库升到最新`,
			);

		const { rows: policies } = await client.query<{
			policy: string;
			table: string;
		}>(
			`select policyname as policy, tablename as "table" from pg_policies where schemaname = $1`,
			[target.schema],
		);
		for (const { policy, table } of policies)
			await client.query(`drop policy "${policy}" on "${table}"`);
		const views = [...derived.matchAll(/^CREATE VIEW (\S+) /gm)].map(
			(match) => match[1] as string,
		);
		await client.query(
			statements(`drop view if exists ${views.join(", ")}`, target.catalog),
		);
		await run(client, initial, derived, target.catalog);

		const drift = await driftFromInitial(client, target, initial);
		if (drift.length > 0)
			throw new Error(
				`${target.schema} 的表结构与 ${initial.version} 不一致，没有登记：\n${drift.join("\n")}`,
			);
		await record(client, initial);
	});
	return migrateSchema(client, { ...target, provisionRoles, migrations });
}

const DECLARED_POLICIES = SCOPED_TABLES.flatMap((table) => {
	const { name, policies } = getTableConfig(table);
	return policies.map((policy) => [name, policy.name] as const);
});

/** 人员读取全靠行级安全隔离：迁移之外有人关了它或删了策略，读取必须拒绝而不是放行。 */
async function unprotectedTables(
	client: Connection,
	schema: string,
): Promise<string[]> {
	const { rows } = await client.query<{ name: string }>(
		`select req.tbl || '.' || req.policy as name
		 from unnest($2::text[], $3::text[]) with ordinality as req(tbl, policy, at)
		 left join pg_class c on c.relnamespace = to_regnamespace(quote_ident($1))
			and c.relname = req.tbl and c.relkind = 'r'
		 left join pg_policy p on p.polrelid = c.oid and p.polname = req.policy
		 where c.oid is null or not c.relrowsecurity or p.polqual is null
		 order by req.at`,
		[
			schema,
			DECLARED_POLICIES.map(([table]) => table),
			DECLARED_POLICIES.map(([, policy]) => policy),
		],
	);
	return rows.map((row) => row.name);
}

/** 约束还没核对过全部记录，就是旧条件还没换完；没有这条约束时由「迁移没执行」来报。 */
async function hasLegacySpecs(
	client: Connection,
	schema: string,
): Promise<boolean> {
	const { rows } = await client.query<{ legacy: boolean }>(
		`select exists(
			select from pg_constraint
			where conrelid = to_regclass($1) and conname = 'search_turn_spec_canonical' and not convalidated
		) as legacy`,
		[`${quoted(schema)}.search_turn`],
	);
	return rows[0]?.legacy === true;
}

/**
 * 只读核对：不建表、不建角色、不改策略，线上进程启动读取前与部署体检共用。
 * 库里登记了代码还不认识的更新迁移不算问题：先迁移、后换代码是正常的发布顺序。
 */
export async function checkSchemaReady(
	client: Connection,
	{
		schema,
		catalog,
		migrations = readMigrations(),
	}: SchemaTarget & { migrations?: readonly Migration[] },
): Promise<SchemaReport> {
	const ledger = `${quoted(schema)}.${LEDGER}`;
	const { rows: present } = await client.query<{ present: boolean }>(
		"select to_regclass($1) is not null as present",
		[ledger],
	);
	const applied = present[0]?.present
		? new Map(
				(
					await client.query<{ version: string; checksum: string }>(
						`select version, checksum from ${ledger}`,
					)
				).rows.map((row) => [row.version, row.checksum]),
			)
		: new Map<string, string>();
	// SET ROLE 按会话用户的成员关系放行，与当前角色无关。
	const { rows: roles } = await client.query<{ name: string }>(
		`select r.name from unnest($1::text[]) with ordinality as r(name, at)
		 left join pg_roles s on s.rolname = r.name
		 where s.oid is null or not pg_has_role(session_user, s.oid, 'SET')
		 order by r.at`,
		[[READER_ROLE, QUERY_ROLE]],
	);
	return {
		pending: migrations
			.filter((one) => !applied.has(one.version))
			.map((one) => one.version),
		mismatched: editedAfterApply(applied, migrations),
		staleViews: await staleModuleViews(client, schema, catalog),
		unprotected: await unprotectedTables(client, schema),
		missingRoles: roles.map((row) => row.name),
		legacySpecs: await hasLegacySpecs(client, schema),
	};
}

export function pendingMigrationsMessage(pending: readonly string[]): string {
	return `数据库结构落后于代码：有 ${pending.length} 个迁移没有执行（${pending.join("、")}），请运行 bun run db:migrate`;
}

export function mismatchedMigrationsMessage(
	mismatched: readonly string[],
): string {
	return `已执行的迁移 ${mismatched.join("、")} 与代码里的文件内容不一致。${EDITED_HINT}`;
}

export function unprotectedTablesMessage(
	unprotected: readonly string[],
): string {
	return `读取策略 ${unprotected.join("、")} 缺失或没有条件，行级安全不完整：请按 migrations/ 里的定义恢复`;
}

export const LEGACY_SPECS_MESSAGE =
	"搜索记录里还有旧格式的条件，请运行 bun run db:upgrade-specs";

export function schemaReadyProblem(report: SchemaReport): string | null {
	// 迁移没跑完时视图与策略自然对不上，只报迁移这一条。
	if (report.pending.length > 0)
		return pendingMigrationsMessage(report.pending);
	const problems = [
		...(report.mismatched.length > 0
			? [mismatchedMigrationsMessage(report.mismatched)]
			: []),
		...(report.staleViews.length > 0
			? [staleModuleViewsMessage(report.staleViews)]
			: []),
		...(report.unprotected.length > 0
			? [unprotectedTablesMessage(report.unprotected)]
			: []),
		...(report.missingRoles.length > 0
			? [
					`数据库账号不能切换到只读角色 ${report.missingRoles.join("、")}，请运行 bun run db:migrate 创建并授权`,
				]
			: []),
		...(report.legacySpecs ? [LEGACY_SPECS_MESSAGE] : []),
	];
	return problems.length > 0 ? problems.join("；") : null;
}
