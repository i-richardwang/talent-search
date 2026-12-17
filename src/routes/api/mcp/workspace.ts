import { createFileRoute } from "@tanstack/react-router";
import { handleWorkspaceMcp } from "#/surfaces/mcp/workspace-http";

export const Route = createFileRoute("/api/mcp/workspace")({
	server: {
		handlers: {
			POST: ({ request }) => handleWorkspaceMcp(request),
			GET: ({ request }) => handleWorkspaceMcp(request),
			DELETE: ({ request }) => handleWorkspaceMcp(request),
		},
	},
});
