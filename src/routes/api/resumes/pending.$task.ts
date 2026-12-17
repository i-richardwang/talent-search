import { createFileRoute } from "@tanstack/react-router";
import { handlePendingResumeFile } from "#/surfaces/http/resumes-http";

export const Route = createFileRoute("/api/resumes/pending/$task")({
	server: {
		handlers: {
			GET: ({ request, params }) =>
				handlePendingResumeFile(request, params.task),
		},
	},
});
