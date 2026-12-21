import { Client } from "pg";
import { migrateSchema } from "#/platform/db/migrations";
import { catalogOf, tempSchema } from "./schema-name";

/** 临时 schema 与线上库走同一套迁移，不另写一份建表逻辑。 */
export async function isolatedDatabase(base: string) {
	const schema = tempSchema();
	const catalog = catalogOf(schema);
	const connection = new Client({ connectionString: base });
	await connection.connect();
	try {
		await migrateSchema(connection, { schema, catalog });
	} finally {
		await connection.end();
	}
	const url = new URL(base);
	url.searchParams.set("options", `-c search_path=${schema}`);
	return {
		url: url.toString(),
		schema,
		catalog,
		async close() {
			const cleanup = new Client({ connectionString: base });
			await cleanup.connect();
			try {
				await cleanup.query(`drop schema ${catalog}, ${schema} cascade`);
			} finally {
				await cleanup.end();
			}
		},
	};
}

/** 须在覆写连接环境变量后再动态加载应用数据库单例，确保连接指向临时 schema。 */
export async function withEvaluation<T>(
	work: (corpus: typeof import("./corpus")) => Promise<T>,
) {
	const base = process.env.DATABASE_URL;
	if (!base) throw new Error("模型验收需要 DATABASE_URL");
	const isolated = await isolatedDatabase(base);
	process.env.DATABASE_URL = isolated.url;
	process.env.TALENT_CATALOG_SCHEMA = isolated.catalog;
	process.env.TALENT_SOURCE = "csv-dir";
	process.env.TALENT_CSV_DIR = "src/capabilities/corpus/sources/sample";
	process.env.DERIVE_MODE = "model";
	try {
		return await work(await import("./corpus"));
	} finally {
		try {
			await (await import("#/platform/db")).pool.end();
		} finally {
			await isolated.close();
		}
	}
}
