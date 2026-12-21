import { createFileRoute } from "@tanstack/react-router";
import { handleSearchVerify } from "#/surfaces/http/search-verify";
export const Route = createFileRoute("/api/search/verify")({
	server: { handlers: { POST: ({ request }) => handleSearchVerify(request) } },
});
