import "@tanstack/react-start/server-only";
import {
	REVIEW_BODY_BYTES,
	type ReviewOutcome,
	submitReviewItem,
} from "#/corpus/work-queue";
import { readBody } from "./request-body";
import { reviewToken } from "./review-judge";

/** 未开放外部整理时返回 404 以区别于 401。 */
export function configured(): boolean {
	return reviewToken() !== undefined;
}

export function authorized(request: Request): boolean {
	const token = reviewToken();
	return (
		token !== undefined &&
		request.headers.get("authorization") === `Bearer ${token}`
	);
}

export function rejectReview(request: Request) {
	if (!configured())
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
