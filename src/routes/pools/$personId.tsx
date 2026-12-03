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
import { localDate } from "#/lib/format";
import { fetchPerson } from "#/server/functions";
import { useLocalDay } from "../-lib/local-day";

/** 在人才池列表上展开可见档案，关闭后保留池、筛选、排序和分页；支持在当前页连续切换上下位候选人。 */
export const Route = createFileRoute("/pools/$personId")({
	loader: async ({ params }) => {
		const data = await fetchPerson({ data: { personId: params.personId } });
		if (!data) throw notFound();
		return { data, today: localDate(new Date()) };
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
	const { data, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { board } = useLoaderData({ from: "/pools" });
	const navigate = useNavigate();
	const search = Route.useSearch();
	const rows = board.list.tab === "members" ? board.list.table.rows : [];

	return (
		<PersonRecord
			close={useClose()}
			data={data}
			navigation={siblingNavigation(rows, data.person.personId, (personId) => {
				void navigate({
					params: { personId },
					replace: true,
					resetScroll: false,
					search,
					to: "/pools/$personId",
				});
			})}
			today={today}
		/>
	);
}

function PersonNotFound() {
	return (
		<PersonDrawer close={useClose()} title="没有这份档案">
			<Empty
				description="可以回到人才池重新查找。"
				title="找不到这份人才档案"
			/>
		</PersonDrawer>
	);
}
