import "@tanstack/react-start/server-only";
import { askSearch } from "#/agents/search/ask";
import { QUERIES } from "#/capabilities/catalog";
import type { AnyQuery } from "#/capabilities/registry";
import { profileConfigured } from "#/platform/ai/router";
import type { TurnCodec } from "./codec";

/** 助手只给一种搜索方式。个人 MCP 保留原来的两个入口。 */
export function workspaceQueries(
	codec?: Pick<TurnCodec, "searchBindings">,
): readonly AnyQuery[] {
	if (!codec) return [...QUERIES, askSearch()];
	if (!profileConfigured("understanding")) return QUERIES;
	return [
		...QUERIES.filter((q) => q.toolName !== "search_talent"),
		askSearch(undefined, (text) => codec.searchBindings(text)),
	];
}
