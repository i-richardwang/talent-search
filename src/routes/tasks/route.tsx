import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import { pageParam } from "#/kernel/paging";
import { TASK_KINDS, type TaskPages } from "#/kernel/task";
import { tasksStatus } from "#/surfaces/rpc/admin-functions";
import { AdminPage } from "../-components/admin-page";
import { MasterDetail } from "../-components/master-detail";
import { titled } from "../-lib/page-title";
import { poll } from "../-lib/poll";
import { TaskBoard } from "./-components/task-board";

export const Route = createFileRoute("/tasks")({
	beforeLoad: ({ context }) => {
		if (!context.user?.abilities["task:manage"]) throw redirect({ to: "/" });
	},
	validateSearch: (search: Record<string, unknown>): TaskPages => {
		const pages: TaskPages = {};
		for (const kind of TASK_KINDS) {
			const page = pageParam(search[kind]);
			if (page) pages[kind] = page;
		}
		return pages;
	},
	loaderDeps: ({ search }) => search,
	loader: ({ deps }) => tasksStatus({ data: deps }),
	head: titled("任务"),
	component: Tasks,
});

const POLL_BUSY_MS = 2000;
const POLL_IDLE_MS = 10_000;

function Tasks() {
	const { assembly, judge, lanes, running } = Route.useLoaderData();
	const router = useRouter();
	const refresh = useCallback(
		() => router.invalidate({ filter: (match) => match.routeId === Route.id }),
		[router],
	);

	useEffect(
		() =>
			poll(running ? POLL_BUSY_MS : POLL_IDLE_MS, async () => {
				await refresh();
				return true;
			}),
		[running, refresh],
	);

	return (
		<MasterDetail>
			<AdminPage title="任务">
				<TaskBoard
					assembly={assembly}
					busy={running}
					judge={judge}
					lanes={lanes}
					onDone={refresh}
				/>
			</AdminPage>
		</MasterDetail>
	);
}
