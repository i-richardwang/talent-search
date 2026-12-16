import "@tanstack/react-start/server-only";
import {
	type AuthInfo,
	type CallToolResult,
	createMcpHandler,
	McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { WORKSPACE_OPS_MAX, workspaceOps } from "#/lib/workspace-ops";
import type { Actor } from "../access";
import { failureMessage } from "./errors";
import { commitOperations, operationGuideFor, previewOperations } from "./ops";
import { readToolsFor, type ToolBody } from "./tools";

export const WORKSPACE_BODY_BYTES = 128 * 1024;

const operations = z.object({ operations: workspaceOps });

function toolResult(body: ToolBody, isError = false): CallToolResult {
	return {
		isError,
		structuredContent: body,
		content: [{ type: "text", text: JSON.stringify(body) }],
	};
}

function settle(work: Promise<ToolBody>): Promise<CallToolResult> {
	return work.then(toolResult, (error: unknown) =>
		toolResult({ error: failureMessage(error) }, true),
	);
}

function operationGuide(kinds: readonly string[]) {
	return `operations 是 1–${WORKSPACE_OPS_MAX} 项操作，每项按 kind 区分：\n${kinds.join("；\n")}。\n所有 personId、listId、touchId、userId 必须先用查询工具确定，不能凭姓名猜。`;
}

/** 按 Actor 能力装配一份独立的工作台 MCP；不可写时不注册写工具。 */
export function createWorkspaceMcp(actor: Actor) {
	const server = new McpServer({
		name: "talent-search-workspace",
		version: "1.0.0",
	});
	for (const def of readToolsFor(actor))
		server.registerTool(
			def.name,
			{
				description: def.description,
				inputSchema: def.input,
				annotations: { readOnlyHint: true, openWorldHint: false },
			},
			(input) => settle(def.run(actor, input)),
		);
	if (!actor.canWrite) return server;
	const guide = operationGuide(operationGuideFor(actor, "mcp"));
	server.registerTool(
		"preview_operations",
		{
			description: `预检一批写操作，不改任何数据。逐项返回 status（ready 可以执行 / needs_confirm 要先向用户确认，例如接管他人保护期内的跟进，确认后把 takeover 设为 confirm 或 confirmTakeover 设为 true 再预检 / blocked 不能执行，看 reason）、target、diff 前后对比与 warning。执行前必须先预检并把结果给用户确认。\n${guide}`,
			inputSchema: operations,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		({ operations }) =>
			settle(previewOperations(actor, operations).then((items) => ({ items }))),
	);
	server.registerTool(
		"commit_operations",
		{
			description: `执行用户已确认的一批写操作（与预检时相同的 operations）。逐项执行、逐项回执：applied 已生效、skipped 没有实际变化、failed 失败（看 message）。失败项不影响其他项，不要整批重试，只重提失败且修正过的项。\n${guide}`,
			inputSchema: operations,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		({ operations }) => settle(commitOperations(actor, operations)),
	);
	return server;
}

type ActorInfo = AuthInfo & { extra: { actor: Actor } };

export function actorInfo(actor: Actor, token: string): ActorInfo {
	return {
		token,
		clientId: actor.auth.kind === "token" ? actor.auth.tokenId : actor.id,
		scopes: actor.auth.kind === "token" ? [actor.auth.scope] : [],
		extra: { actor },
	};
}

function actorFrom(info: AuthInfo | undefined): Actor {
	const actor = info?.extra?.actor;
	if (!actor) throw new Error("工作台请求缺少已认证身份");
	return actor as Actor;
}

/** 处理器全局一份；每个请求按调用方传入的已认证 Actor 新建一份隔离的 McpServer，用完即弃。 */
export const workspaceMcp = createMcpHandler(
	({ authInfo }) => createWorkspaceMcp(actorFrom(authInfo)),
	{ maxRequestBodySize: WORKSPACE_BODY_BYTES, responseMode: "sse" },
);
