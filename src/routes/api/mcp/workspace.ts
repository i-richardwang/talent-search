import { createFileRoute } from "@tanstack/react-router";
import { handleWorkspaceMcp } from "#/server/workspace/mcp-http";

export const Route = createFileRoute("/api/mcp/workspace")({
	server: {
		handlers: {
			POST: ({ request }) => handleWorkspaceMcp(request),
			GET: ({ request }) => handleWorkspaceMcp(request),
			DELETE: ({ request }) => handleWorkspaceMcp(request),
		},
	},
});
