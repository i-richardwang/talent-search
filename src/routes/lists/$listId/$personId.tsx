import {
	createFileRoute,
	notFound,
	useLoaderData,
	useNavigate,
} from "@tanstack/react-router";
import {
	PersonDrawer,
	PersonRecord,
	siblingNavigation,
} from "#/components/person-drawer";
import { Empty } from "#/components/ui/empty";
import { loadListPerson } from "#/server/functions";

/** 在个人清单上展开成员档案，关闭后回到同一页；支持在当前页连续切换上下位成员。 */
export const Route = createFileRoute("/lists/$listId/$personId")({
	loader: async ({ params }) => {
		const data = await loadListPerson({ data: params });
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
	const { person, educations, interviews, segments, sources, touches, lists } =
		Route.useLoaderData();
	const { table } = useLoaderData({ from: "/lists/$listId" });
	const navigate = useNavigate();
	const search = Route.useSearch();
	const { listId } = Route.useParams();

	return (
		<PersonRecord
			close={useClose()}
			currentListId={listId}
			educations={educations}
			interviews={interviews}
			navigation={siblingNavigation(table.rows, person.personId, (personId) => {
				void navigate({
					params: { listId, personId },
					replace: true,
					resetScroll: false,
					search,
					to: "/lists/$listId/$personId",
				});
			})}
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
