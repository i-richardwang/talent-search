import "@tanstack/react-start/server-only";
import { reviewApiOpen, reviewToken } from "#/capabilities/corpus/review-judge";
import {
	REVIEW_BODY_BYTES,
	type ReviewOutcome,
	submitReviewItem,
} from "#/capabilities/corpus/work-queue";
import { readBody } from "#/platform/http/request-body";

export function authorized(request: Request): boolean {
	const token = reviewToken();
	return (
		token !== undefined &&
		request.headers.get("authorization") === `Bearer ${token}`
	);
}

export function rejectReview(request: Request) {
	if (!reviewApiOpen())
		return Response.json({ error: "not found" }, { status: 404 });
	if (!authorized(request))
		return Response.json({ error: "unauthorized" }, { status: 401 });
}

/** HTTP 提交仅校验结构后入队，领域规则校验留待整理任务应用时执行。 */
export async function submit(
	request: Request,
	onAccepted?: () => Promise<unknown>,
): Promise<ReviewOutcome> {
	const raw = await readBody(request, REVIEW_BODY_BYTES);
	if (raw === null) return { ok: false, why: "这份判定太大" };
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return { ok: false, why: "这份判定不是 JSON" };
	}
	return submitReviewItem(body, "structure", { onAccepted });
}
