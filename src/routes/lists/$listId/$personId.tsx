import {
	createFileRoute,
	notFound,
	useLoaderData,
	useNavigate,
} from "@tanstack/react-router";
import { DetailDrawer } from "#/components/detail-drawer";
import { PersonRecord, siblingNavigation } from "#/components/person-drawer";
import { Empty } from "#/components/ui/empty";
import { localDate } from "#/kernel/format";
import { fetchPerson } from "#/surfaces/rpc/people-functions";
import { useLocalDay } from "../../-lib/local-day";

export const Route = createFileRoute("/lists/$listId/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: params });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
	},
	component: PersonPage,
	notFoundComponent: PersonNotFound,
});

function useClose() {
	const navigate = useNavigate();
	const search = Route.useSearch();
	const { listId } = Route.useParams();
	return () =>
		navigate({
			resetScroll: false,
			search,
			params: { listId },
			to: "/lists/$listId",
		});
}

function PersonPage() {
	const { data, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { list, table } = useLoaderData({ from: "/lists/$listId" });
	const navigate = useNavigate();
	const search = Route.useSearch();
	const { listId } = Route.useParams();

	return (
		<PersonRecord
			close={useClose()}
			data={data}
			navigation={siblingNavigation(
				table.rows,
				data.person.personId,
				(personId) => {
					void navigate({
						params: { listId, personId },
						replace: true,
						resetScroll: false,
						search,
						to: "/lists/$listId/$personId",
					});
				},
			)}
			scene={{ kind: "list", listId, canEdit: list.canEditMembers }}
			today={today}
		/>
	);
}

function PersonNotFound() {
	return (
		<DetailDrawer close={useClose()} title="没有这份档案">
			<Empty description="可以回到清单重新查找。" title="找不到这份人才档案" />
		</DetailDrawer>
	);
}
