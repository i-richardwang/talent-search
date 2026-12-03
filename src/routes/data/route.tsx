import {
	createFileRoute,
	Outlet,
	useLoaderData,
	useParams,
} from "@tanstack/react-router";
import { localDate } from "#/lib/format";
import { dataList } from "#/server/functions";
import {
	AdminPage,
	listSearchParams,
	useListPending,
	useTargetQuery,
} from "../-components/admin-page";
import { useLocalDay } from "../-lib/local-day";
import { PeopleTable } from "./-components/people-table";

/**
 * 人员总库：当前账号看得到的每一个人。点一个人从右侧打开和别处同一份详情（`/data/$personId`）。
 * 按姓名、工号或名字下面那一行写出的公司、部门、岗位找人，找词和翻页在服务端做，词和页码写进地址。
 */
export const Route = createFileRoute("/data")({
	validateSearch: listSearchParams,
	loaderDeps: ({ search }) => ({ page: search.page, q: search.q }),
	loader: async ({ deps }) => ({
		list: await dataList({ data: deps }),
		today: localDate(new Date()),
	}),
	head: () => ({ meta: [{ title: "人员总库 · 人才搜索" }] }),
	component: Data,
});

function Data() {
	const { list, today } = Route.useLoaderData();
	useLocalDay(today, Route.id);
	const { user } = useLoaderData({ from: "__root__" });
	const { q } = Route.useSearch();
	// 开着的是哪一个人。它是子路由的参数，所以宽松地取——没开详情时就是 undefined。
	const { personId } = useParams({ strict: false });
	const pending = useListPending("/data");
	const targetQuery = useTargetQuery("/data");

	return (
		<AdminPage fill title="人员总库">
			<PeopleTable
				admin={Boolean(user?.admin)}
				list={list}
				pending={pending}
				q={q}
				selected={personId}
				targetQuery={targetQuery ?? q}
				today={today}
			/>
			{/* 点开的那个人从右侧覆盖（`data/$personId.tsx`），表在底下保持原样 */}
			<Outlet />
		</AdminPage>
	);
}
