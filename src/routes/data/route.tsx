import {
	createFileRoute,
	Outlet,
	useLoaderData,
	useParams,
} from "@tanstack/react-router";
import { localDate } from "#/lib/format";
import { dataList } from "#/server/functions";
import {
	AdminPage,
	listSearchParams,
	useListPending,
	useTargetQuery,
} from "../-components/admin-page";
import { useLocalDay } from "../-lib/local-day";
import { PeopleTable } from "./-components/people-table";

export const Route = createFileRoute("/data")({
	validateSearch: listSearchParams,
	loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
	loader: async ({ deps }) => ({
		list: await dataList({ data: deps }),
		today: localDate(new Date()),
	}),
	head: () => ({ meta: [{ title: "人员总库 · 人才搜索" }] }),
	component: Data,
});

function Data() {
	const { list, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { user } = useLoaderData({ from: "__root__" });
	const { q } = Route.useSearch();
	const { personId } = useParams({ strict: false });
	const pending = useListPending("/data");
	const targetQuery = useTargetQuery("/data");

	return (
		<AdminPage fill title="人员总库">
			<PeopleTable
				admin={Boolean(user?.admin)}
				list={list}
				pending={pending}
				q={q}
				selected={personId}
				targetQuery={targetQuery ?? q}
				today={today}
			/>
			<Outlet />
		</AdminPage>
	);
}
