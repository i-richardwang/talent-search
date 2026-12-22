import "@tanstack/react-start/server-only";
import {
	type AuthInfo,
	type CallToolResult,
	createMcpHandler,
	McpServer,
	type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { workspaceQueries } from "#/agents/workspace/queries";
import { failureMessage } from "#/capabilities/errors";
import {
	commandsFor,
	commitCommands,
	describeQuery,
	executeQuery,
	operationGuideFor,
	operationsSchemaFor,
	planCommands,
	queriesFor,
	queryInput,
} from "#/capabilities/executor";
import type { RunContext } from "#/capabilities/registry";
import {
	type CommitOutcome,
	planDigest,
	WORKSPACE_OPS_MAX,
} from "#/kernel/workspace-ops";
import type { Actor } from "#/platform/auth/access";

export const WORKSPACE_BODY_BYTES = 128 * 1024;

type ToolBody = Record<string, unknown>;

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

function operationGuide(actor: Actor) {
	return `operations 是 1–${WORKSPACE_OPS_MAX} 项操作，每项按 kind 区分：\n${operationGuideFor(actor, "mcp").join("；\n")}。\n所有 personId、listId、touchId、userId 必须先用查询工具确定，不能凭姓名猜。`;
}

function previewStatuses(actor: Actor) {
	const confirmable = commandsFor(actor, "mcp").some(
		(c) => c.kind === "record_touch" || c.kind === "set_owner",
	);
	return confirmable
		? "status（ready 可以执行 / needs_confirm 要先向用户确认，例如接管他人保护期内的跟进；用户确认后带上这次预检返回的 digest 去执行才会生效 / blocked 不能执行，看 reason）"
		: "status（ready 可以执行 / blocked 不能执行，看 reason）";
}

/** 外部助手替令牌持有人读，看得到的与站内助手一样多。 */
const ZONE = "workspace";

const HALTED = {
	needs_confirm:
		"这批操作没有执行：其中有需要先确认的项。把 items 给用户看，确认后带上这里的 digest 再提交一次。",
	drifted:
		"这批操作没有执行：数据在预检之后有变化。把最新的 items 给用户看，确认后带上这里的 digest 再提交一次。",
} as const;

function commitBody(outcome: CommitOutcome): ToolBody {
	if (outcome.status === "committed") return outcome.result;
	const { items, digest } = outcome.plan;
	return {
		[outcome.status === "drifted" ? "drifted" : "needsConfirm"]: true,
		message: HALTED[outcome.status],
		items,
		digest,
	};
}

function runContextOf(ctx: ServerContext): RunContext {
	const token = ctx.mcpReq._meta?.progressToken;
	if (token === undefined) return { signal: ctx.mcpReq.signal };
	let progress = 0;
	return {
		signal: ctx.mcpReq.signal,
		progress: (message) => {
			progress += 1;
			ctx.mcpReq
				.notify({
					method: "notifications/progress",
					params: { progressToken: token, progress, message },
				})
				.catch(() => {});
		},
	};
}

export function createWorkspaceMcp(actor: Actor) {
	const server = new McpServer({
		name: "talent-search-workspace",
		version: "1.0.0",
	});
	const queries = queriesFor(actor, "mcp", {
		queries: workspaceQueries(),
		zone: ZONE,
	});
	for (const query of queries)
		server.registerTool(
			query.toolName,
			{
				description: describeQuery(query, actor, "mcp"),
				inputSchema: queryInput(query, actor),
				annotations:
					query.readOnly === false
						? {
								readOnlyHint: false,
								destructiveHint: false,
								idempotentHint: false,
								openWorldHint: false,
							}
						: { readOnlyHint: true, openWorldHint: false },
			},
			(input, ctx) =>
				settle(
					executeQuery(query, actor, "mcp", input, {
						...runContextOf(ctx),
						zone: ZONE,
					}),
				),
		);
	const operations = operationsSchemaFor(actor, "mcp");
	if (!operations) return server;
	const guide = operationGuide(actor);
	server.registerTool(
		"preview_operations",
		{
			description: `预检一批写操作，不改任何数据：整批按顺序试做后全部撤回，后面的操作看得到前面操作的效果。逐项返回 ${previewStatuses(actor)}、target、diff 前后对比与 warning，另返回这次预检的 digest。执行前必须先预检并把结果给用户确认。\n${guide}`,
			inputSchema: operations,
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		({ operations }) => settle(planCommands(actor, "mcp", operations)),
	);
	server.registerTool(
		"commit_operations",
		{
			description: `执行用户已确认的一批写操作（与预检时相同的 operations）。digest 填预检返回的那一串：带上它表示用户确认的就是那份预检。没带 digest 却有 needs_confirm 的项（返回 needsConfirm），或数据在预检之后有变化（返回 drifted）时，整批都不执行，并返回最新的 items 与 digest。idempotencyKey 可选，由你为这一批生成：断线重试时带同一个，已经执行过就直接返回上次的回执。逐项回执：applied 已生效、skipped 没有实际变化、failed 失败（看 message）。失败项不影响其他项，不要整批重试，只重提失败且修正过的项。\n${guide}`,
			inputSchema: operations.extend({
				digest: planDigest.optional(),
				idempotencyKey: z.string().min(1).max(128).optional(),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		({ operations, digest, idempotencyKey }) =>
			settle(
				commitCommands(actor, "mcp", operations, {
					expectedDigest: digest,
					idempotencyKey: idempotencyKey && `mcp:${actor.id}:${idempotencyKey}`,
				}).then(commitBody),
			),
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
