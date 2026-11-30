import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { PersonDrawer, PersonRecord } from "#/components/person-drawer";
import { Empty } from "#/components/ui/empty";
import { dataPerson } from "#/server/functions";
import { isListMember } from "#/server/list-functions";

/** 在个人清单上展开成员档案，关闭后回到同一页。 */
export const Route = createFileRoute("/lists/$listId/$personId")({
	loader: async ({ params }) => {
		if (
			!(await isListMember({
				data: { list: params.listId, person: params.personId },
			}))
		)
			throw notFound();
		const data = await dataPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return data;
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
	const { person, segments, sources, touches, lists } = Route.useLoaderData();
	return (
		<PersonRecord
			close={useClose()}
			currentListId={Route.useParams().listId}
			person={person}
			sources={sources}
			touches={touches}
			lists={lists}
			segments={segments}
		/>
	);
}

function PersonNotFound() {
	return (
		<PersonDrawer close={useClose()} title="没有这份档案">
			<Empty
				description="可以回到人才库重新查找。"
				title="找不到这份人才档案"
			/>
		</PersonDrawer>
	);
}
