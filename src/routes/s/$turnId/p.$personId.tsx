import {
	createFileRoute,
	notFound,
	useLoaderData,
} from "@tanstack/react-router";
import { fetchPerson } from "#/server/functions";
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
		return data;
	},
	component: Detail,
	/* 找不到工号时只换这一栏：`notFound()` 由抛它的 loader 所属的路由处理，名单留着。 */
	notFoundComponent: PersonNotFound,
	/* 取数据出错同样只换这一栏 */
	errorComponent: PersonFailed,
	/* 换人时 loader 要查一次库：快的时候不画骨架，免得闪一下；画出来就留够一段，也免得闪。 */
	pendingMs: 200,
	pendingMinMs: 300,
	pendingComponent: PersonPending,
});

/** 这个人的档案用父路由那次检索里他的证据，证据不另查库。 */
function Detail() {
	const {
		person,
		owner,
		educations,
		interviews,
		timeline,
		sources,
		touches,
		lists,
	} = Route.useLoaderData();
	const { result: search, thread } = useLoaderData({ from: "/s/$turnId" });
	// 按人排的名单没有证据：档案只有时间线
	const result =
		search?.order === "evidence"
			? search.results.find((r) => r.person.personId === person.personId)
			: undefined;
	return (
		<Person
			owner={owner}
			person={person}
			educations={educations}
			interviews={interviews}
			sources={sources}
			touches={touches}
			lists={lists}
			currentTurnIds={thread.map((turn) => turn.id)}
			inConversation={thread[0]?.mode === "conversation"}
			evidence={result?.evidence ?? []}
			timeline={timeline}
		/>
	);
}
