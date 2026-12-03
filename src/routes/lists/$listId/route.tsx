import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { localDate } from "#/lib/format";
import { listQueryText, pageParam } from "#/lib/paging";
import {
	LIST_SORT,
	MEMBER_STAGES,
	type MemberStage,
} from "#/lib/sourcing-list";
import { followFilter, intentFilter } from "#/lib/talent-pool";
import { loadListBoard } from "#/server/list-functions";
import { useLocalDay } from "../../-lib/local-day";
import { ListWorkspace } from "./-components/list-workspace";
import type { ListSearch } from "./-lib/list-search";

export const Route = createFileRoute("/lists/$listId")({
	validateSearch: (s: Record<string, unknown>): ListSearch => {
		const intent = intentFilter.safeParse(s.intent);
		const follow = followFilter.safeParse(s.follow);
		const sort = LIST_SORT.safeParse(s.sort);
		const stage =
			typeof s.stage === "string" &&
			(MEMBER_STAGES as readonly string[]).includes(s.stage)
				? (s.stage as MemberStage)
				: undefined;
		return {
			q: listQueryText(s.q) || undefined,
			page: pageParam(s.page),
			type:
				s.type === "在职员工" || s.type === "外部候选人" ? s.type : undefined,
			owner:
				typeof s.owner === "string" && s.owner.trim() && s.owner.length <= 64
					? s.owner.trim()
					: undefined,
			stage,
			intent: intent.success ? intent.data : undefined,
			follow: follow.success ? follow.data : undefined,
			sort: sort.success && sort.data !== "added" ? sort.data : undefined,
			view: s.view === "board" ? "board" : undefined,
		};
	},
	loaderDeps: ({ search }) => search,
	loader: async ({ params, deps, context }) => {
		const external = context.user?.poolAccess !== "none";
		const today = localDate(new Date());
		const filter = {
			list: params.listId,
			type: external ? deps.type : undefined,
			owner: external && deps.type !== "在职员工" ? deps.owner : undefined,
			stage: deps.stage,
			intent: external && deps.type !== "在职员工" ? deps.intent : undefined,
			follow: external && deps.type !== "在职员工" ? deps.follow : undefined,
			sort: external ? deps.sort : undefined,
			today,
			q: deps.q ?? "",
		};
		const board = await loadListBoard({
			data: {
				...filter,
				page: deps.page ?? 1,
				board: deps.view === "board" ? true : undefined,
			},
		});
		if (!board) throw notFound();
		return { ...board, external, today };
	},
	head: ({ loaderData }) => ({
		meta: [
			{
				title: loaderData
					? `${loaderData.list.name} · 寻访清单 · 人才搜索`
					: "寻访清单 · 人才搜索",
			},
		],
	}),
	component: ListPage,
});

function ListPage() {
	const data = Route.useLoaderData();
	useLocalDay(data.today, Route.id);
	return (
		<ListWorkspace {...data} key={data.list.id} search={Route.useSearch()}>
			<Outlet />
		</ListWorkspace>
	);
}
