import { createFileRoute } from "@tanstack/react-router";
import { claimReviewWords, receiveReview } from "#/surfaces/http/review-http";

export const Route = createFileRoute("/api/review")({
	server: {
		handlers: {
			GET: ({ request }) => claimReviewWords(request),
			POST: ({ request }) => receiveReview(request),
		},
	},
});
