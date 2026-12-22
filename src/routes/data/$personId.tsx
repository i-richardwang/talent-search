import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { DetailDrawer } from "#/components/detail-drawer";
import { PersonRecord } from "#/components/person-drawer";
import { Empty } from "#/components/ui/empty";
import { localDate } from "#/kernel/format";
import { fetchPerson } from "#/surfaces/rpc/people-functions";
import { useLocalDay } from "../-lib/local-day";

export const Route = createFileRoute("/data/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
	},
	component: PersonPage,
	notFoundComponent: PersonNotFound,
});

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
		<DetailDrawer close={useClose()} title="没有这份档案">
			<Empty
				description="可以回到人员总库重新查找。"
				title="找不到这份人才档案"
			/>
		</DetailDrawer>
	);
}
