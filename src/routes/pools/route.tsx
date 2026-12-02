import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { submitResume } from "#/components/resume-upload";
import { toast } from "#/components/ui/toast";
import { localDate } from "#/lib/format";
import {
	changePool,
	draftTouch,
	loadPoolAssignees,
	loadPoolBoard,
	poolOrganizations,
	recordTouch,
	setPersonOwner,
	submitDecision,
} from "#/server/talent-functions";
import { useListPending } from "../-components/admin-page";
import { useLocalDay } from "../-lib/local-day";
import { type PoolActions, PoolBoard } from "./-pool-board";
import { poolSearch, readOnlyPoolRedirect } from "./-search";

export const Route = createFileRoute("/pools")({
	beforeLoad: ({ context, search }) => {
		if (!context.user || context.user.poolAccess === "none")
			throw redirect({ to: "/" });
		if (context.user.poolAccess === "read") {
			const clean = readOnlyPoolRedirect(search);
			if (clean) throw redirect({ to: "/pools", replace: true, search: clean });
		}
	},
	validateSearch: poolSearch,
	loaderDeps: ({ search }) => ({
		...search,
		pool: search.poolId,
		q: search.q,
		tab: search.tab ?? ("members" as const),
		page: search.page ?? 1,
	}),
	loader: async ({ deps }) => {
		const today = localDate(new Date());
		return { today, board: await loadPoolBoard({ data: { ...deps, today } }) };
	},
	head: () => ({ meta: [{ title: "外部人才池 · 人才搜索" }] }),
	component: Page,
});

function Page() {
	const { board, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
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

	const actions: PoolActions = {
		draftTouch: (person, text, today) =>
			draftTouch({ data: { person, text, today } }),
		recordTouch: (person, touch) => recordTouch({ data: { person, touch } }),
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
		loadAssignees: (poolId) => loadPoolAssignees({ data: { poolId } }),
		assignOwners: async (people, toUserId) => {
			const res = await setPersonOwner({
				data: { action: "assign", people, toUserId },
			});
			refreshAfterWrite();
			return "updated" in res && typeof res.updated === "number"
				? { updated: res.updated, skipped: res.skipped }
				: { updated: people.length, skipped: 0 };
		},
		refresh,
	};
	return (
		<PoolBoard
			actions={actions}
			board={board}
			pending={pending}
			target={target}
			today={today}
		>
			<Outlet />
		</PoolBoard>
	);
}
