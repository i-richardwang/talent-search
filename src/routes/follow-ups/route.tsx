import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { toast } from "#/components/ui/toast";
import { usePublishWorkspaceContext } from "#/components/workspace-context";
import { localDate } from "#/kernel/format";
import {
	draftTouch,
	loadFollowUps,
	recordTouch,
} from "#/surfaces/rpc/talent-functions";
import { useListTarget } from "../-components/admin-page";
import { MasterDetail } from "../-components/master-detail";
import { useLocalDay } from "../-lib/local-day";
import { assertRouteModule } from "../-lib/module-guard";
import { titled } from "../-lib/page-title";
import { refreshSection } from "../-lib/refresh";
import {
	type FollowUpActions,
	FollowUpsBoard,
} from "./-components/follow-ups-board";
import { followUpSearch } from "./-search";

export const Route = createFileRoute("/follow-ups")({
	staticData: { module: "pool" },
	beforeLoad: ({ context }) => {
		assertRouteModule(context, "pool");
		if (!context.user?.abilities["pool:operate"]) throw redirect({ to: "/" });
	},
	validateSearch: followUpSearch,
	loaderDeps: ({ search }) => search,
	loader: async ({ deps }) => {
		const today = localDate(new Date());
		return {
			today,
			board: await loadFollowUps({
				data: { ...deps, page: deps.page ?? 1, today },
			}),
		};
	},
	head: titled("我的跟进"),
	component: Page,
});

function Page() {
	const { board, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const pending = useListTarget("/follow-ups") !== undefined;
	const search = Route.useSearch();
	usePublishWorkspaceContext({
		page: "follow-ups",
		view: search.view ?? "due",
	});
	const router = useRouter();
	const refresh = () =>
		refreshSection(router, Route.id).catch(() =>
			toast.error("跟进已保存，列表未能刷新"),
		);
	const actions: FollowUpActions = {
		draftTouch: (person, text, day) =>
			draftTouch({ data: { person, text, today: day } }),
		recordTouch: (person, touch, takeover) =>
			recordTouch({ data: { person, takeover, touch } }),
		refresh,
	};
	return (
		<MasterDetail>
			<FollowUpsBoard
				actions={actions}
				board={board}
				pending={pending}
				search={search}
				today={today}
			/>
		</MasterDetail>
	);
}
