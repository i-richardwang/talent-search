// 供外部复核服务调用的标准 HTTP JSON 接口（不走前端 createServerFn）；鉴权与校验见 src/server/review.ts。

import { createFileRoute } from "@tanstack/react-router";
import {
	claimReviewBatch,
	reviewLimitOf,
	reviewReceipt,
} from "#/corpus/work-queue";
import { scheduleAfterResults } from "#/server/jobs";
import { rejectReview, submit } from "#/server/review";

export const Route = createFileRoute("/api/review")({
	server: {
		handlers: {
			GET: async ({ request }) =>
				rejectReview(request) ??
				Response.json(await claimReviewBatch(reviewLimitOf(request.url))),
			POST: async ({ request }) => {
				const denied = rejectReview(request);
				if (denied) return denied;
				const receipt = reviewReceipt(
					await submit(request, () => scheduleAfterResults("review")),
				);
				if (!receipt.status) return Response.json({ accepted: true });
				const status = { invalid: 400, missing: 404, taken: 409 }[
					receipt.status
				];
				return Response.json({ error: receipt.error }, { status });
			},
		},
	},
});
