import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { PersonDrawer, PersonRecord } from "#/components/person-drawer";
import { Empty } from "#/components/ui/empty";
import { localDate } from "#/lib/format";
import { fetchPerson } from "#/server/functions";
import { useLocalDay } from "../-lib/local-day";

/** 人员总库上点开一个人：和别处同一份详情，关掉回到刚才那张表。 */
export const Route = createFileRoute("/data/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
	},
	component: PersonPage,
	notFoundComponent: PersonNotFound,
});

/** 关掉抽屉是回到刚才那张表，所以词和页码原样带回去。 */
function useClose() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	return () => void navigate({ search, to: "/data" });
}

function PersonPage() {
	const { data, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	return <PersonRecord close={useClose()} data={data} today={today} />;
}

function PersonNotFound() {
	return (
		<PersonDrawer close={useClose()} title="没有这份档案">
			<Empty
				description="可以回到人员总库重新查找。"
				title="找不到这份人才档案"
			/>
		</PersonDrawer>
	);
}
