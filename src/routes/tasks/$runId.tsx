import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { DetailDrawer } from "#/components/detail-drawer";
import { Empty } from "#/components/ui/empty";
import { taskLog } from "#/surfaces/rpc/admin-functions";
import { recordIdParam } from "../-lib/record-id";
import { RunLogDrawer } from "./-components/run-log";

export const Route = createFileRoute("/tasks/$runId")({
	shouldReload: ({ cause }) => cause === "enter",
	loader: async ({ params }) => {
		const runId = recordIdParam(params.runId);
		const run = await taskLog({ data: { runId } });
		if (!run) throw notFound();
		return run;
	},
	component: RunLog,
	notFoundComponent: Missing,
});
function useClose() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	return () => void navigate({ to: "/tasks", search });
}
function RunLog() {
	return <RunLogDrawer run={Route.useLoaderData()} close={useClose()} />;
}
function Missing() {
	return (
		<DetailDrawer close={useClose()} title="运行记录">
			<Empty title="找不到这次运行" description="返回任务页选择一次运行。" />
		</DetailDrawer>
	);
}
