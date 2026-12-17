import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
	useParams,
} from "@tanstack/react-router";
import { GitBranchIcon, TableIcon } from "lucide-react";
import { ToggleGroup } from "#/components/ui/toggle-group";
import { listQueryText, pageParam } from "#/kernel/paging";
import { excludedTable } from "#/surfaces/rpc/admin-functions";
import { termTable, termTree } from "#/surfaces/rpc/corpus-functions";
import { AdminPage, useListPending } from "../-components/admin-page";
import { titled } from "../-lib/page-title";
import { TermTable } from "./-components/term-table";
import { TermTreeView } from "./-components/term-tree";
import { rejudge } from "./-lib/rejudge";

type TermSearch = {
	q: string;
	page: ReturnType<typeof pageParam>;
	excluded?: true;
	view?: "tree";
};

function termSearch(search: Record<string, unknown>): TermSearch {
	const excluded = search.excluded === true;
	return {
		q: listQueryText(search.q),
		page: pageParam(search.page),
		...(excluded && { excluded: true }),
		...(!excluded && search.view === "tree" && { view: "tree" as const }),
	};
}

export const Route = createFileRoute("/terms")({
	beforeLoad: ({ context, search }) => {
		if (search.excluded && !context.user?.abilities["term:review"])
			throw redirect({
				search: { ...search, excluded: undefined },
				to: "/terms",
			});
	},
	validateSearch: termSearch,
	loaderDeps: ({ search }) => ({
		excluded: search.excluded ?? false,
		page: search.page,
		q: search.q,
		view: search.view,
	}),
	loader: async ({ deps: { excluded, view, ...query } }) => {
		if (!excluded && view === "tree") {
			return { mode: "tree" as const, items: await termTree() };
		}
		return {
			mode: "table" as const,
			table: await (excluded ? excludedTable : termTable)({ data: query }),
		};
	},
	head: titled("技能词典"),
	component: Terms,
});

function Terms() {
	const loaded = Route.useLoaderData();
	const { q, excluded = false, view } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { user } = Route.useRouteContext();
	const { word } = useParams({ strict: false });
	const pending = useListPending("/terms");
	const target = useLocation({
		select: (location) =>
			location.pathname === "/terms" ? termSearch(location.search) : undefined,
		structuralSharing: true,
	});
	const activeExcluded =
		user?.abilities["term:review"] && target
			? Boolean(target.excluded)
			: excluded;
	const activeView =
		!activeExcluded && (target?.view ?? view) === "tree" ? "tree" : "table";

	return (
		<AdminPage
			right={
				!activeExcluded && (
					<ToggleGroup
						aria-label="技能词典视图"
						onChange={(next) =>
							void navigate({
								search: {
									q: "",
									page: undefined,
									view: next === "tree" ? "tree" : undefined,
								},
							})
						}
						options={[
							{ value: "table", label: "列表", icon: TableIcon },
							{ value: "tree", label: "层级树", icon: GitBranchIcon },
						]}
						value={activeView}
					/>
				)
			}
			title="技能词典"
		>
			{loaded.mode === "tree" ? (
				<TermTreeView
					items={loaded.items}
					selected={word}
					showPending={Boolean(user?.abilities["term:review"])}
				/>
			) : (
				<TermTable
					activeExcluded={activeExcluded}
					excluded={excluded}
					pending={pending}
					q={q}
					targetQuery={target?.q ?? q}
					rejudge={user?.abilities["term:review"] ? rejudge : undefined}
					selected={word}
					table={loaded.table}
				/>
			)}
			<Outlet />
		</AdminPage>
	);
}
