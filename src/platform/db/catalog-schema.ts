import { type SQL, sql } from "drizzle-orm";

export function catalogSchema(env: NodeJS.ProcessEnv = process.env): string {
	const name = env.TALENT_CATALOG_SCHEMA?.trim() || "catalog";
	if (!/^[a-z_][a-z0-9_]*$/.test(name))
		throw new Error(`TALENT_CATALOG_SCHEMA 不是合法的 schema 名：${name}`);
	return name;
}

/** 检索看得到的全部经历：待业不算；一个人的几份资料写了同一段时，只算查看者看得到的最早一份。 */
export function catalogExperience(): SQL {
	return sql`${sql.identifier(catalogSchema())}.experience`;
}
