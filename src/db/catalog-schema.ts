export function catalogSchema(): string {
	const name = process.env.TALENT_CATALOG_SCHEMA?.trim() || "catalog";
	if (!/^[a-z_][a-z0-9_]*$/.test(name))
		throw new Error(`TALENT_CATALOG_SCHEMA 不是合法的 schema 名：${name}`);
	return name;
}
