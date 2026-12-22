import { createFileRoute, useParams } from "@tanstack/react-router";
import { localDate } from "#/kernel/format";
import { dataList } from "#/surfaces/rpc/people-functions";
import {
	AdminPage,
	listSearchParams,
	useListTarget,
} from "../-components/admin-page";
import { MasterDetail } from "../-components/master-detail";
import { useLocalDay } from "../-lib/local-day";
import { titled } from "../-lib/page-title";
import { PeopleTable } from "./-components/people-table";

export const Route = createFileRoute("/data")({
	validateSearch: listSearchParams,
	loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
	loader: async ({ deps }) => ({
		list: await dataList({ data: deps }),
		today: localDate(new Date()),
	}),
	head: titled("人员总库"),
	component: Data,
});

function Data() {
	const { list, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { q } = Route.useSearch();
	const { personId } = useParams({ strict: false });
	const target = useListTarget("/data");

	return (
		<MasterDetail>
			<AdminPage fill title="人员总库">
				<PeopleTable
					list={list}
					pending={target !== undefined}
					q={q}
					selected={personId}
					targetQuery={target?.q ?? q}
					today={today}
				/>
			</AdminPage>
		</MasterDetail>
	);
}
