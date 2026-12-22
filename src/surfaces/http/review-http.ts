import "@tanstack/react-start/server-only";
import { reviewApiOpen, reviewToken } from "#/capabilities/corpus/review-judge";
import {
	claimReviewBatch,
	REVIEW_BODY_BYTES,
	reviewLimitOf,
	reviewReceipt,
	submitReviewItem,
} from "#/capabilities/corpus/work-queue";
import { readBody } from "#/platform/http/request-body";
import { scheduleAfterResults } from "#/platform/jobs/queue";
import { rejectCorpusCaller, sealed } from "./corpus-gate";

const RECEIPT_STATUS = { invalid: 400, missing: 404, taken: 409 } as const;

export function rejectReview(request: Request) {
	return rejectCorpusCaller(
		request,
		reviewApiOpen() ? reviewToken() : undefined,
	);
}

export async function claimReviewWords(request: Request): Promise<Response> {
	return (
		rejectReview(request) ??
		sealed(await claimReviewBatch(reviewLimitOf(request.url)))
	);
}

/** 与 MCP 的 review_submit 走同一个提交函数：判定当场按这个词和它的参考词核对，不合格的不入库。 */
export async function receiveReview(
	request: Request,
	onAccepted: () => Promise<unknown> = () => scheduleAfterResults("review"),
): Promise<Response> {
	const denied = rejectReview(request);
	if (denied) return denied;
	const raw = await readBody(request, REVIEW_BODY_BYTES);
	if (raw === null) return sealed({ error: "提交内容超过 64 KiB" }, 413);
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return sealed({ error: "这份判定不是 JSON" }, 400);
	}
	const receipt = reviewReceipt(await submitReviewItem(body, { onAccepted }));
	if ("accepted" in receipt) return sealed({ accepted: true });
	return sealed({ error: receipt.error }, RECEIPT_STATUS[receipt.status]);
}
