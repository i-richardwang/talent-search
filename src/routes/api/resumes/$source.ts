import { createFileRoute } from "@tanstack/react-router";
import { handleResumeFile } from "#/surfaces/http/resumes-http";

export const Route = createFileRoute("/api/resumes/$source")({
	server: {
		handlers: {
			GET: ({ request, params }) => handleResumeFile(request, params.source),
		},
	},
});
