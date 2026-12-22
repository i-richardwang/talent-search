import { createFileRoute } from "@tanstack/react-router";
import { handleSearchCompile } from "#/surfaces/http/search-compile";

export const Route = createFileRoute("/api/search/compile")({
	server: {
		handlers: {
			GET: ({ request }) => handleSearchCompile(request),
			DELETE: ({ request }) => handleSearchCompile(request),
		},
	},
});
