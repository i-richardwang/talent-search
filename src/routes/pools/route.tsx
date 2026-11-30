import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { submitResume } from "#/components/resume-upload";
import { toast } from "#/components/ui/toast";
import {
	changePool,
	loadPoolBoard,
	poolOrganizations,
	reviewResume,
	submitDecision,
} from "#/server/talent-functions";
import { AdminPage, useListPending } from "../-components/admin-page";
import { useCommit } from "../-lib/commit";
import { type PoolActions, PoolBoard } from "./-pool-board";
import { poolSearch } from "./-search";

export const Route = createFileRoute("/pools")({
	beforeLoad: ({ context }) => {
		if (!context.user || context.user.poolAccess === "none")
			throw redirect({ to: "/" });
	},
	validateSearch: poolSearch,
	loaderDeps: ({ search }) => ({
		...search,
		pool: search.poolId,
		q: search.q,
		tab: search.tab ?? ("members" as const),
		page: search.page ?? 1,
	}),
	loader: ({ deps }) => loadPoolBoard({ data: deps }),
	head: () => ({ meta: [{ title: "外部人才池 · 人才搜索" }] }),
	component: Page,
});

function Page() {
	const board = Route.useLoaderData();
	const pending = useListPending("/pools");
	const target = useLocation({
		select: (location) =>
			location.pathname.startsWith("/pools")
				? poolSearch(location.search)
				: undefined,
		structuralSharing: true,
	});
	const router = useRouter();
	const refresh = () =>
		router.invalidate({ filter: (match) => match.routeId === Route.id });
	function refreshAfterWrite() {
		void refresh().catch(() => toast.error("人才池已更新，列表未能刷新"));
	}
	const { commit } = useCommit();
	const actions: PoolActions = {
		searchPool: async (name) => {
			if (
				!(await commit(
					{ kind: "spec", spec: { conditions: [] } },
					{ pool: name },
				))
			)
				toast.error("未能开始搜索");
		},
		review: (id) => reviewResume({ data: id }),
		decide: async (id, choice) => {
			await submitDecision({ data: { id, choice } });
			refreshAfterWrite();
		},
		upload: submitResume,
		savePool: async (data) => {
			await changePool({ data });
			refreshAfterWrite();
		},
		orgs: () => poolOrganizations(),
		refresh,
	};
	return (
		<AdminPage title="外部人才池">
			<PoolBoard
				actions={actions}
				board={board}
				pending={pending}
				target={target}
			/>
			<Outlet />
		</AdminPage>
	);
}
