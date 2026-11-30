import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { listQueryText, pageParam } from "#/lib/paging";
import { loadListBoard } from "#/server/list-functions";
import { type ListSearch, ListWorkspace } from "./-list-workspace";

export const Route = createFileRoute("/lists/$listId")({
	validateSearch: (s: Record<string, unknown>): ListSearch => ({
		q: listQueryText(s.q) || undefined,
		page: pageParam(s.page),
		type: s.type === "在职员工" || s.type === "外部候选人" ? s.type : undefined,
	}),
	loaderDeps: ({ search }) => search,
	loader: async ({ params, deps, context }) => {
		const external = context.user?.poolAccess !== "none";
		const filter = {
			list: params.listId,
			type: external ? deps.type : undefined,
			q: deps.q ?? "",
		};
		const board = await loadListBoard({
			data: { ...filter, page: deps.page ?? 1 },
		});
		if (!board) throw notFound();
		return { ...board, external };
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
	return (
		<ListWorkspace {...Route.useLoaderData()} search={Route.useSearch()}>
			<Outlet />
		</ListWorkspace>
	);
}
