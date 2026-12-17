import "@tanstack/react-start/server-only";
import {
	pendingResumeResponse,
	resumeResponse,
} from "#/capabilities/pool/resume-files";
import { requireViewer } from "#/platform/auth/access";
import { moduleEnabled } from "#/platform/runtime/deployment";

const notFound = () => new Response(null, { status: 404 });

/** 没有查看外部人才库能力时按不存在处理，不暴露原件是否存在。 */
export async function handleResumeFile(
	request: Request,
	source: string,
): Promise<Response> {
	if (!moduleEnabled("pool")) return notFound();
	const user = await requireViewer(request.headers);
	if (!user.abilities["pool:read"]) return notFound();
	return resumeResponse(
		user.id,
		source,
		new URL(request.url).searchParams.has("download"),
	);
}

export async function handlePendingResumeFile(
	request: Request,
	task: string,
): Promise<Response> {
	if (!moduleEnabled("pool")) return notFound();
	const user = await requireViewer(request.headers, "pool:operate");
	return pendingResumeResponse(user.id, task);
}
