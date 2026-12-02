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
import { dataPerson } from "#/server/functions";

/** 在人才池列表上展开可见档案，关闭后保留池、筛选、排序和分页；支持在当前页连续切换上下位候选人。 */
export const Route = createFileRoute("/pools/$personId")({
	loader: async ({ params }) => {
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
	return () => void navigate({ resetScroll: false, search, to: "/pools" });
}

function PersonPage() {
	const { person, educations, interviews, segments, sources, touches, lists } =
		Route.useLoaderData();
	const { board } = useLoaderData({ from: "/pools" });
	const navigate = useNavigate();
	const search = Route.useSearch();
	const rows = board.list.tab === "members" ? board.list.table.rows : [];

	return (
		<PersonRecord
			close={useClose()}
			educations={educations}
			interviews={interviews}
			navigation={siblingNavigation(rows, person.personId, (personId) => {
				void navigate({
					params: { personId },
					replace: true,
					resetScroll: false,
					search,
					to: "/pools/$personId",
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
