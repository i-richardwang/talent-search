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

/** 在跟进队列上展开候选人档案，关闭后保留视图、筛选和分页；支持在当前页连续切换上下位。 */
export const Route = createFileRoute("/follow-ups/$personId")({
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
	return () => void navigate({ resetScroll: false, search, to: "/follow-ups" });
}

function PersonPage() {
	const profile = Route.useLoaderData();
	const { board } = useLoaderData({ from: "/follow-ups" });
	const navigate = useNavigate();
	const search = Route.useSearch();

	return (
		<PersonRecord
			{...profile}
			close={useClose()}
			navigation={siblingNavigation(
				board.table.rows,
				profile.person.personId,
				(personId) => {
					void navigate({
						params: { personId },
						replace: true,
						resetScroll: false,
						search,
						to: "/follow-ups/$personId",
					});
				},
			)}
		/>
	);
}

function PersonNotFound() {
	return (
		<PersonDrawer close={useClose()} title="没有这份档案">
			<Empty
				description="可以回到我的跟进重新查找。"
				title="找不到这份人才档案"
			/>
		</PersonDrawer>
	);
}
