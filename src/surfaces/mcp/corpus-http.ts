import "@tanstack/react-start/server-only";
import { challenge, rejectForeignOrigin } from "#/platform/http/mcp-guard";
import { scheduleAfterResults } from "#/platform/jobs/queue";
import { rejectDerive } from "#/surfaces/http/derive-http";
import { rejectReview } from "#/surfaces/http/review-http";
import { createCorpusMcp } from "./corpus-mcp";

const derive = createCorpusMcp("derive", {
	onAccepted: () => scheduleAfterResults("derive"),
});
const review = createCorpusMcp("review", {
	onAccepted: () => scheduleAfterResults("review"),
});

export async function handleCorpusMcp(
	request: Request,
	scope: string,
): Promise<Response> {
	if (scope !== "derive" && scope !== "review")
		return new Response(null, { status: 404 });
	const denied =
		scope === "derive" ? rejectDerive(request) : rejectReview(request);
	if (denied?.status === 404) return denied;
	const foreign = rejectForeignOrigin(request);
	if (foreign) return foreign;
	if (denied) return challenge(denied, `talent-search-${scope}`);
	return (scope === "derive" ? derive : review).fetch(request);
}
