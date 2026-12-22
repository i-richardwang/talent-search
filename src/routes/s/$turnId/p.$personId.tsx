import {
	createFileRoute,
	notFound,
	useLoaderData,
	useSearch,
} from "@tanstack/react-router";
import { use } from "react";
import { useDeployment } from "#/components/deployment-context";
import { localDate } from "#/kernel/format";
import { activeConditions } from "#/kernel/search/query";
import { canRecheck } from "#/kernel/search/verification";
import { fetchPerson } from "#/surfaces/rpc/people-functions";
import { loadPersonMatch } from "#/surfaces/rpc/search-functions";
import { useLocalDay } from "../../-lib/local-day";
import {
	Person,
	PersonFailed,
	PersonNotFound,
	PersonPending,
} from "./-components/person";
import { SiblingContext } from "./-lib/keyboard-flow";
import { usePersonMatch } from "./-lib/person-match";
import { VerificationContext } from "./-lib/turn-verify";
import { activeView, toFilters } from "./-lib/view-params";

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
	const { modules } = useDeployment();
	const filters = toFilters(
		activeView(useSearch({ from: "/s/$turnId" }), modules),
	);
	const match = usePersonMatch({
		scope: JSON.stringify([turnId, filters]),
		personId,
		search,
		load: () => loadPersonMatch({ data: { turnId, filters, personId } }),
	});
	const rechecking = verification?.rechecking.has(personId) ?? false;
	return (
		<Person
			data={data}
			evidence={match?.evidence ?? []}
			verification={match?.verification}
			labels={labels}
			navigation={use(SiblingContext)}
			onReverify={
				verification?.available &&
				match &&
				canRecheck(match.verification) &&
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
