import { parseArgs } from "node:util";
import { Client } from "pg";
import { catalogSchema } from "#/platform/db/catalog-schema";
import { baselineSchema, migrateSchema } from "#/platform/db/migrations";

const USAGE = `用法：bun run db:migrate [--baseline] [--no-roles]
  --baseline  给此前用 db:push 建好的库登记初始迁移（只需一次），再执行后续迁移
  --no-roles  不建只读角色，由数据库管理员预先建好 talent_reader、talent_query 并授权给本账号`;

function options() {
	try {
		const { values } = parseArgs({
			options: {
				baseline: { type: "boolean", default: false },
				"no-roles": { type: "boolean", default: false },
			},
			allowPositionals: false,
		});
		return values;
	} catch {
		throw new Error(USAGE);
	}
}

try {
	const flags = options();
	const url = process.env.DATABASE_URL?.trim();
	if (!url) throw new Error("DATABASE_URL 未配置");
	const catalog = catalogSchema();
	const client = new Client({ connectionString: url });
	await client.connect();
	try {
		const { rows } = await client.query<{ schema: string | null }>(
			"select current_schema() as schema",
		);
		const schema = rows[0]?.schema;
		if (!schema) throw new Error("连接没有默认 schema，请检查 search_path");
		const applied = await (flags.baseline ? baselineSchema : migrateSchema)(
			client,
			{ schema, catalog, provisionRoles: !flags["no-roles"] },
		);
		if (flags.baseline) console.log(`已为 ${schema} 登记初始迁移`);
		console.log(
			applied.length > 0
				? `已执行 ${applied.length} 个迁移：${applied.join("、")}`
				: "库结构已是最新，没有要执行的迁移",
		);
	} finally {
		await client.end();
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
