import {
	createFileRoute,
	notFound,
	useLoaderData,
} from "@tanstack/react-router";
import { use } from "react";
import { canRecheck } from "#/components/search-verification";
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
import { VerificationContext } from "./-lib/turn-verify";

export const Route = createFileRoute("/s/$turnId/p/$personId")({
	// 核验期间名单每隔几秒重取一次；开着的档案只在打开时或被明确要求时才重取。
	shouldReload: ({ cause }) => cause === "enter",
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
	const verification = use(VerificationContext);
	const { turnId } = Route.useParams();
	const labels = new Map(
		activeConditions(thread.find((t) => t.id === turnId)?.spec ?? null).map(
			(c) => [c.id, c.label],
		),
	);
	const { personId } = data.person;
	const result =
		search?.order === "evidence"
			? search.results.find((r) => r.person.personId === personId)
			: undefined;
	const rechecking = verification?.rechecking.has(personId) ?? false;
	return (
		<Person
			data={data}
			evidence={result?.evidence ?? []}
			verification={result?.verification}
			labels={labels}
			navigation={use(SiblingContext)}
			onReverify={
				verification?.available &&
				result &&
				canRecheck(result.verification) &&
				!rechecking
					? () => verification.reverifyPerson(personId)
					: undefined
			}
			rechecking={rechecking}
			today={today}
			turnIds={thread.map((turn) => turn.id)}
		/>
	);
}
