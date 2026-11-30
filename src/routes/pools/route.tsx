import {
	createFileRoute,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { toast } from "#/components/ui/toast";
import {
	addResume,
	changePool,
	loadPoolBoard,
	poolOrganizations,
	reviewResume,
	submitDecision,
} from "#/server/talent-functions";
import { AdminPage, useListPending } from "../-components/admin-page";
import { type PoolActions, PoolBoard } from "./-pool-board";
import { poolSearch } from "./-search";

export const Route = createFileRoute("/pools")({
	validateSearch: poolSearch,
	loaderDeps: ({ search }) => ({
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
			location.pathname === "/pools" ? poolSearch(location.search) : undefined,
		structuralSharing: true,
	});
	const router = useRouter();
	const refresh = () =>
		router.invalidate({ filter: (match) => match.routeId === Route.id });
	function refreshAfterWrite() {
		void refresh().catch(() => toast.error("人才池已更新，列表未能刷新"));
	}
	const actions: PoolActions = {
		review: (id) => reviewResume({ data: id }),
		decide: async (id, choice) => {
			await submitDecision({ data: { id, choice } });
			refreshAfterWrite();
		},
		upload: async (poolId, file, touch) => {
			const form = new FormData();
			form.set("pool", poolId);
			form.set("file", file);
			form.set("notes", touch?.notes ?? "");
			if (touch?.intent) form.set("intent", touch.intent);
			if (touch?.nextFollowUp) form.set("nextFollowUp", touch.nextFollowUp);
			if (touch?.touched) form.set("touched", touch.touched);
			await addResume({ data: form });
		},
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
		</AdminPage>
	);
}
