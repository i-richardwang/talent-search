import "@tanstack/react-start/server-only";
import { getViewConfig } from "drizzle-orm/pg-core";
import type { PoolClient } from "pg";
import {
	MODULE_GATED_CATALOG_VIEWS,
	MODULE_GATED_PUBLIC_VIEWS,
} from "./schema";

const PUBLIC_GATED = MODULE_GATED_PUBLIC_VIEWS.map(
	(view) => getViewConfig(view).name,
);
const CATALOG_GATED = MODULE_GATED_CATALOG_VIEWS.map(
	(view) => getViewConfig(view).name,
);

/**
 * 视图按创建者权限运行、绕过基表 RLS，必须确认全部模块门控视图的定义中都包含 talent.modules。
 * 独立于数据库连接池，供启动读取与部署体检共用。
 */
export async function staleModuleViews(
	client: Pick<PoolClient, "query">,
	own: string,
	catalog: string,
): Promise<string[]> {
	const gated = [
		...PUBLIC_GATED.map((view) => [own, view] as const),
		...CATALOG_GATED.map((view) => [catalog, view] as const),
	];
	const { rows } = await client.query<{ name: string }>(
		`select req.schema || '.' || req.view as name
		 from unnest($1::text[], $2::text[]) as req(schema, view)
		 left join pg_namespace n on n.nspname = req.schema
		 left join pg_class c on c.relnamespace = n.oid and c.relname = req.view and c.relkind = 'v'
		 where c.oid is null or strpos(pg_get_viewdef(c.oid), 'talent.modules') = 0`,
		[gated.map(([schema]) => schema), gated.map(([, view]) => view)],
	);
	return rows.map((row) => row.name);
}

export function staleModuleViewsMessage(stale: readonly string[]): string {
	return `视图 ${stale.join("、")} 缺少模块门控，请按 docs/DATABASE-UPGRADE.md 重建视图`;
}
