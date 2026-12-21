import "@tanstack/react-start/server-only";
import { askSearch } from "#/agents/search/ask";
import { QUERIES } from "#/capabilities/catalog";
import type { AnyQuery } from "#/capabilities/registry";

const ASK_SEARCH = askSearch();

/** 工作台对外的全部只读能力：领域查询加上要调起搜索智能体的「按需求搜人」。 */
export function workspaceQueries(): readonly AnyQuery[] {
	return [...QUERIES, ASK_SEARCH];
}
