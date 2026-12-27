import { createHash } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { type Migration, readMigrations } from "#/platform/db/migrations";
import { catalogOf, tempSchema } from "../scripts/evaluation/schema-name";

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL 未配置");

export const base = baseUrl;
export const migrations = readMigrations();
export const dialect = new PgDialect();

export function migration(version: string, body: string): Migration {
	return {
		version,
		sql: body,
		checksum: createHash("sha256").update(body).digest("hex"),
	};
}

export function createTempTarget() {
	const schema = tempSchema();
	return { schema, catalog: catalogOf(schema) };
}
