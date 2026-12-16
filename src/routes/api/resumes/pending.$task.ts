import { createFileRoute } from "@tanstack/react-router";
import { pendingResumeResponse } from "#/capabilities/pool/resume-files";
import { requireViewer } from "#/platform/auth/access";
import { moduleEnabled } from "#/platform/runtime/deployment";
export const Route = createFileRoute("/api/resumes/pending/$task")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				if (!moduleEnabled("pool")) return new Response(null, { status: 404 });
				const user = await requireViewer(request.headers, "pool:operate");
				return pendingResumeResponse(user.id, params.task);
			},
		},
	},
});
