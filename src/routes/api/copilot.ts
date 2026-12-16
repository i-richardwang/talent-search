import { createFileRoute } from "@tanstack/react-router";
import { handleCopilotStream } from "#/server/workspace/copilot-http";

export const Route = createFileRoute("/api/copilot")({
	server: {
		handlers: {
			POST: ({ request }) => handleCopilotStream(request),
		},
	},
});
