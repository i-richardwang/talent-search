import { createFileRoute } from "@tanstack/react-router";
import { handleCopilotStream } from "#/surfaces/http/copilot-sse";

export const Route = createFileRoute("/api/copilot")({
	server: {
		handlers: {
			GET: ({ request }) => handleCopilotStream(request),
			DELETE: ({ request }) => handleCopilotStream(request),
			POST: ({ request }) => handleCopilotStream(request),
		},
	},
});
