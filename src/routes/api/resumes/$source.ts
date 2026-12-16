import { createFileRoute } from "@tanstack/react-router";
import { moduleEnabled } from "#/lib/deployment.server";
import { requireViewer } from "#/server/access";
import { resumeResponse } from "#/server/resume-files";
export const Route = createFileRoute("/api/resumes/$source")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				if (!moduleEnabled("pool")) return new Response(null, { status: 404 });
				const user = await requireViewer(request.headers);
				if (!user.abilities["pool:read"])
					return new Response(null, { status: 404 });
				return resumeResponse(
					user.id,
					params.source,
					new URL(request.url).searchParams.has("download"),
				);
			},
		},
	},
});
