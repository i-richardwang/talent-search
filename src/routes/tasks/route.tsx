import {
	createFileRoute,
	Outlet,
	redirect,
	useRouter,
} from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import type { TaskPages } from "#/capabilities/corpus/tasks";
import { pageParam } from "#/kernel/paging";
import { TASK_KINDS } from "#/kernel/task";
import { tasksStatus } from "#/surfaces/rpc/admin-functions";
import { AdminPage } from "../-components/admin-page";
import { titled } from "../-lib/page-title";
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

	useEffect(() => {
		const timer = setInterval(
			() => void refresh(),
			running ? POLL_BUSY_MS : POLL_IDLE_MS,
		);
		return () => clearInterval(timer);
	}, [running, refresh]);

	return (
		<AdminPage title="任务">
			<TaskBoard
				assembly={assembly}
				busy={running}
				judge={judge}
				lanes={lanes}
				onDone={refresh}
			/>
			<Outlet />
		</AdminPage>
	);
}
