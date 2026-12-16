import "@tanstack/react-start/server-only";
import { createCorpusMcp } from "./corpus-mcp";
import { rejectDerive } from "./derive-api";
import { scheduleAfterResults } from "./jobs";
import { challenge, rejectForeignOrigin } from "./mcp-guard";
import { rejectReview } from "./review";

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
