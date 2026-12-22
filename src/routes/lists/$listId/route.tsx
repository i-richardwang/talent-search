import { createFileRoute, notFound } from "@tanstack/react-router";
import { followFilter, intentFilter } from "#/kernel/candidates";
import { localDate } from "#/kernel/format";
import { listQueryText, pageParam } from "#/kernel/paging";
import { LIST_SORT, MEMBER_STAGES } from "#/kernel/sourcing-list";
import { loadListBoard } from "#/surfaces/rpc/list-functions";
import { MasterDetail } from "../../-components/master-detail";
import { useLocalDay } from "../../-lib/local-day";
import { moduleGuard } from "../../-lib/module-guard";
import { pageTitle } from "../../-lib/page-title";
import { ListWorkspace } from "./-components/list-workspace";
import { type ListSearch, listMemberFilters } from "./-lib/list-search";

export const Route = createFileRoute("/lists/$listId")({
	staticData: { module: "sourcing" },
	beforeLoad: moduleGuard("sourcing"),
	validateSearch: (s: Record<string, unknown>): ListSearch => {
		const intent = intentFilter.safeParse(s.intent);
		const follow = followFilter.safeParse(s.follow);
		const sort = LIST_SORT.safeParse(s.sort);
		return {
			q: listQueryText(s.q) || undefined,
			page: pageParam(s.page),
			type:
				s.type === "在职员工" || s.type === "外部候选人" ? s.type : undefined,
			owner:
				typeof s.owner === "string" && s.owner.trim() && s.owner.length <= 64
					? s.owner.trim()
					: undefined,
			stage: MEMBER_STAGES.find((stage) => stage === s.stage),
			intent: intent.success ? intent.data : undefined,
			follow: follow.success ? follow.data : undefined,
			sort: sort.success && sort.data !== "added" ? sort.data : undefined,
			view: s.view === "board" ? "board" : undefined,
		};
	},
	loaderDeps: ({ search }) => search,
	loader: async ({ params, deps, context }) => {
		const canReadPool = context.user?.abilities["pool:read"] ?? false;
		const today = localDate(new Date());
		const board = await loadListBoard({
			data: {
				...listMemberFilters(deps, canReadPool),
				list: params.listId,
				today,
				page: deps.page ?? 1,
				board: deps.view === "board" ? true : undefined,
			},
		});
		if (!board) throw notFound();
		return { ...board, today };
	},
	head: ({ loaderData, match }) => ({
		meta: [
			{
				title: pageTitle(
					match.context.deployment.instanceName,
					...(loaderData ? [loaderData.list.name] : []),
					"寻访清单",
				),
			},
		],
	}),
	component: ListPage,
});

function ListPage() {
	const data = Route.useLoaderData();
	useLocalDay(data.today, Route.id);
	return (
		<MasterDetail>
			<ListWorkspace {...data} key={data.list.id} search={Route.useSearch()} />
		</MasterDetail>
	);
}
