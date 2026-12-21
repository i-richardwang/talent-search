import "@tanstack/react-start/server-only";
import { challenge } from "#/platform/http/mcp-guard";
import { scheduleAfterResults } from "#/platform/jobs/queue";
import { unstored } from "#/surfaces/http/corpus-gate";
import { rejectDerive } from "#/surfaces/http/derive-http";
import { rejectReview } from "#/surfaces/http/review-http";
import { createCorpusMcp } from "./corpus-mcp";

const derive = createCorpusMcp("derive", {
	onAccepted: () => scheduleAfterResults("derive"),
});
const review = createCorpusMcp("review", {
	onAccepted: () => scheduleAfterResults("review"),
});

/**
 * 外部解析与整理的 MCP 入口，与对应的 HTTP 接口共用同一道门。
 * 它们随 DERIVE_MODE / REVIEW_JUDGE 开放，不归「个人工作台 MCP」这个可选模块管。
 */
export async function handleCorpusMcp(
	request: Request,
	scope: string,
): Promise<Response> {
	if (scope !== "derive" && scope !== "review")
		return new Response(null, { status: 404 });
	const denied =
		scope === "derive" ? rejectDerive(request) : rejectReview(request);
	if (denied)
		return denied.status === 401
			? challenge(denied, `talent-search-${scope}`)
			: denied;
	return unstored(await (scope === "derive" ? derive : review).fetch(request));
}
