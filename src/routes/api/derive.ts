import { createFileRoute } from "@tanstack/react-router";
import { readDeriveInputs, receiveDeriveResults } from "#/server/derive-api";
import { scheduleAfterResults } from "#/server/jobs";

export const Route = createFileRoute("/api/derive")({
	server: {
		handlers: {
			GET: ({ request }) => readDeriveInputs(request),
			POST: ({ request }) =>
				receiveDeriveResults(request, () => scheduleAfterResults("derive")),
		},
	},
});
