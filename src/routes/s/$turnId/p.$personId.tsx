import {
	createFileRoute,
	notFound,
	useLoaderData,
} from "@tanstack/react-router";
import { use } from "react";
import { localDate } from "#/kernel/format";
import { activeConditions } from "#/kernel/search/query";
import { fetchPerson } from "#/surfaces/rpc/people-functions";
import { useLocalDay } from "../../-lib/local-day";
import {
	Person,
	PersonFailed,
	PersonNotFound,
	PersonPending,
} from "./-components/person";
import { SiblingContext } from "./-lib/keyboard-flow";
import { SearchResultContext } from "./-lib/viewport-verify";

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
	useLocalDay(today, Route.id);
	const { result: search, thread } = useLoaderData({ from: "/s/$turnId" });
	const live = use(SearchResultContext);
	const { turnId } = Route.useParams();
	const labels = new Map(
		activeConditions(thread.find((t) => t.id === turnId)?.spec ?? null).map(
			(c) => [c.id, c.label],
		),
	);
	const result =
		live?.person.personId === data.person.personId
			? live
			: search?.order === "evidence"
				? search.results.find((r) => r.person.personId === data.person.personId)
				: undefined;
	return (
		<Person
			data={data}
			evidence={result?.evidence ?? []}
			verification={result?.verification}
			labels={labels}
			navigation={use(SiblingContext)}
			today={today}
			turnIds={thread.map((turn) => turn.id)}
		/>
	);
}
