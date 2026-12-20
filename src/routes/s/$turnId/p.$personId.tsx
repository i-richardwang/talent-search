import {
	createFileRoute,
	notFound,
	useLoaderData,
	useNavigate,
} from "@tanstack/react-router";
import { siblingNavigation } from "#/components/person-drawer";
import { localDate } from "#/kernel/format";
import { fetchPerson } from "#/surfaces/rpc/people-functions";
import { useLocalDay } from "../../-lib/local-day";
import {
	Person,
	PersonFailed,
	PersonNotFound,
	PersonPending,
} from "./-components/person";

export const Route = createFileRoute("/s/$turnId/p/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
	},
	component: Detail,
	notFoundComponent: PersonNotFound,
	errorComponent: PersonFailed,
	pendingMs: 200,
	pendingMinMs: 300,
	pendingComponent: PersonPending,
});

function Detail() {
	const { data, today } = Route.useLoaderData();
	const navigate = useNavigate();
	useLocalDay(today, Route.id);
	const { result: search, thread } = useLoaderData({ from: "/s/$turnId" });
	const result =
		search?.order === "evidence"
			? search.results.find((r) => r.person.personId === data.person.personId)
			: undefined;
	const navigation = search
		? siblingNavigation(
				search.results.map((r) => r.person),
				data.person.personId,
				(personId) =>
					void navigate({
						from: "/s/$turnId/p/$personId",
						params: (prev) => ({ ...prev, personId }),
						search: (prev) => prev,
						replace: true,
					}),
			)
		: undefined;
	return (
		<Person
			data={data}
			evidence={result?.evidence ?? []}
			navigation={navigation}
			today={today}
			turnIds={thread.map((turn) => turn.id)}
		/>
	);
}
