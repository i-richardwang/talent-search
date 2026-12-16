import { createFileRoute } from "@tanstack/react-router";
import { scheduleAfterResults } from "#/platform/jobs/queue";
import {
	readDeriveInputs,
	receiveDeriveResults,
} from "#/surfaces/http/derive-http";

export const Route = createFileRoute("/api/derive")({
	server: {
		handlers: {
			GET: ({ request }) => readDeriveInputs(request),
			POST: ({ request }) =>
				receiveDeriveResults(request, () => scheduleAfterResults("derive")),
		},
	},
});
