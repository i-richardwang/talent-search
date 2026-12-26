import "@tanstack/react-start/server-only";
import {
	type CallToolResult,
	createMcpHandler,
	McpServer,
} from "@modelcontextprotocol/server";
import {
	CORPUS_TOOLS,
	claimDeriveBatch,
	claimReviewBatch,
	DERIVE_BODY_BYTES,
	REVIEW_BODY_BYTES,
	reviewReceipt,
	submitDeriveBatch,
	submitReviewItem,
} from "#/capabilities/corpus/work-queue";
import { errorTrace } from "#/kernel/errors";

function toolResult(
	body: Record<string, unknown>,
	isError = false,
): CallToolResult {
	return {
		isError,
		structuredContent: body,
		content: [{ type: "text", text: JSON.stringify(body) }],
	};
}

function toolFailure(error: unknown): CallToolResult {
	console.error("语料 MCP 工具调用失败", errorTrace(error));
	return toolResult(
		{ status: "failed", error: "数据处理失败，请查看服务端日志" },
		true,
	);
}

type Scheduling = { onAccepted: () => Promise<unknown> };

function deriveServer({ onAccepted }: Scheduling) {
	const server = new McpServer({
		name: "talent-search-derive",
		version: "1.0.0",
	});
	const { derive_list: list, derive_submit: submit } = CORPUS_TOOLS;
	server.registerTool(
		"derive_list",
		{ description: list.description, inputSchema: list.input },
		(claim) => claimDeriveBatch(claim).then(toolResult, toolFailure),
	);
	server.registerTool(
		"derive_submit",
		{ description: submit.description, inputSchema: submit.input },
		(batch) =>
			submitDeriveBatch(batch, { onAccepted }).then(toolResult, toolFailure),
	);
	return server;
}

function reviewServer({ onAccepted }: Scheduling) {
	const server = new McpServer({
		name: "talent-search-review",
		version: "1.0.0",
	});
	const { review_list: list, review_submit: submit } = CORPUS_TOOLS;
	server.registerTool(
		"review_list",
		{ description: list.description, inputSchema: list.input },
		({ limit }) => claimReviewBatch(limit).then(toolResult, toolFailure),
	);
	server.registerTool(
		"review_submit",
		{ description: submit.description, inputSchema: submit.input },
		(input) =>
			submitReviewItem(input, { onAccepted })
				.then(reviewReceipt)
				.then(
					(receipt) => toolResult(receipt, "error" in receipt),
					toolFailure,
				),
	);
	return server;
}

/** 外部处理方的语料 MCP：无状态投影，每个请求新建一份服务实例；内置处理器在进程内直接调用队列函数。 */
export function createCorpusMcp(
	scope: "derive" | "review",
	scheduling: Scheduling,
) {
	return createMcpHandler(
		() =>
			scope === "derive" ? deriveServer(scheduling) : reviewServer(scheduling),
		{
			maxRequestBodySize:
				scope === "derive" ? DERIVE_BODY_BYTES : REVIEW_BODY_BYTES,
			responseMode: "sse",
		},
	);
}
