import { createFileRoute } from "@tanstack/react-router";
import { handleCopilotStream } from "#/surfaces/http/copilot-sse";

export const Route = createFileRoute("/api/copilot")({
	server: {
		handlers: {
			POST: ({ request }) => handleCopilotStream(request),
		},
	},
});
