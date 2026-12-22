import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { assignOwners, saveTouch } from "#/components/confirmed-writes";
import { submitResume } from "#/components/resume-upload";
import { toast } from "#/components/ui/toast";
import { localDate } from "#/kernel/format";
import {
	draftTouch,
	loadAssignees,
	loadCandidateBoard,
	submitDecision,
} from "#/surfaces/rpc/talent-functions";
import { useListTarget } from "../-components/admin-page";
import { MasterDetail } from "../-components/master-detail";
import {
	candidateSearch,
	readOnlyCandidateRedirect,
} from "../-lib/candidate-search";
import { useLocalDay } from "../-lib/local-day";
import { assertRouteModule } from "../-lib/module-guard";
import { titled } from "../-lib/page-title";
import { refreshSection } from "../-lib/refresh";
import {
	type CandidateActions,
	CandidateBoard,
} from "./-components/candidate-board";

export const Route = createFileRoute("/candidates")({
	staticData: { module: "pool" },
	beforeLoad: ({ context, search }) => {
		assertRouteModule(context, "pool");
		if (!context.user?.abilities["pool:read"]) throw redirect({ to: "/" });
		if (!context.user.abilities["pool:operate"]) {
			const clean = readOnlyCandidateRedirect(search);
			if (clean)
				throw redirect({ to: "/candidates", replace: true, search: clean });
		}
	},
	validateSearch: candidateSearch,
	loaderDeps: ({ search }) => ({
		...search,
		tab: search.tab ?? ("members" as const),
		page: search.page ?? 1,
	}),
	loader: async ({ deps }) => {
		const today = localDate(new Date());
		return {
			today,
			board: await loadCandidateBoard({ data: { ...deps, today } }),
		};
	},
	head: titled("外部人才库"),
	component: Page,
});

function Page() {
	const { board, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const pending = useListTarget("/candidates") !== undefined;
	const router = useRouter();
	const refresh = () => refreshSection(router, Route.id);
	function refreshAfterWrite() {
		void refresh().catch(() => toast.error("已保存，列表未能刷新"));
	}

	const actions: CandidateActions = {
		draftTouch: (person, text, today) =>
			draftTouch({ data: { person, text, today } }),
		saveTouch,
		decide: async (id, choice) => {
			await submitDecision({ data: { id, choice } });
			refreshAfterWrite();
		},
		upload: submitResume,
		loadAssignees: () => loadAssignees(),
		assignOwners: async (people, toUserId) => {
			const result = await assignOwners(people, toUserId);
			refreshAfterWrite();
			return result;
		},
		refresh,
	};
	return (
		<MasterDetail>
			<CandidateBoard
				actions={actions}
				board={board}
				pending={pending}
				search={Route.useSearch()}
				today={today}
			/>
		</MasterDetail>
	);
}
