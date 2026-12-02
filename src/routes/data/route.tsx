import {
	createFileRoute,
	Outlet,
	useLoaderData,
	useParams,
} from "@tanstack/react-router";
import { TalentOperationsOverview } from "#/components/operations-overview";
import { localDate } from "#/lib/format";
import { dataList } from "#/server/functions";
import { loadOperationsOverview } from "#/server/talent-functions";
import {
	AdminPage,
	listSearchParams,
	useListPending,
	useTargetQuery,
} from "../-components/admin-page";
import { useLocalDay } from "../-lib/local-day";
import { PeopleTable } from "./-components/people-table";

/**
 * 数据页：库里此刻有谁。点一个人看他的每一段和解析结果（`/data/$personId`）。
 * 按名字或工号找人，找词和翻页在服务端做，词和页码写进地址。
 */
export const Route = createFileRoute("/data")({
	validateSearch: listSearchParams,
	loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
	loader: async ({ deps }) => {
		const today = localDate(new Date());
		const [list, overview] = await Promise.all([
			dataList({ data: { page: deps.page, q: deps.q } }),
			loadOperationsOverview({ data: { today } }),
		]);
		return { list, overview, today };
	},
	head: () => ({ meta: [{ title: "人员总库 · 人才搜索" }] }),
	component: Data,
});

function Data() {
	const { list, overview, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { user } = useLoaderData({ from: "__root__" });
	const { q } = Route.useSearch();
	// 开着的是哪一个人。它是子路由的参数，所以宽松地取——没开详情时就是 undefined。
	const { personId } = useParams({ strict: false });
	const pending = useListPending("/data");
	const targetQuery = useTargetQuery("/data");

	return (
		<AdminPage title="人员总库">
			<TalentOperationsOverview overview={overview} />
			<PeopleTable
				admin={Boolean(user?.admin)}
				list={list}
				pending={pending}
				q={q}
				selected={personId}
				targetQuery={targetQuery ?? q}
			/>
			{/* 点开的那个人从右侧覆盖（`data/$personId.tsx`），表在底下保持原样 */}
			<Outlet />
		</AdminPage>
	);
}
