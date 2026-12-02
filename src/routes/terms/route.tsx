import {
	createFileRoute,
	Outlet,
	redirect,
	useLocation,
	useParams,
} from "@tanstack/react-router";
import { GitBranchIcon, TableIcon } from "lucide-react";
import { ToggleGroup } from "#/components/ui/toggle-group";
import { listQueryText, pageParam } from "#/lib/paging";
import { excludedTable, termTable, termTree } from "#/server/functions";
import { AdminPage, useListPending } from "../-components/admin-page";
import { TermTable } from "./-components/term-table";
import { TermTreeView } from "./-components/term-tree";
import { rejudge } from "./-lib/rejudge";

/**
 * 标签：此刻简历里有人写的短说法（能力词、外部岗位名）哪些写法归并成了同一个词、
 * 哪个词属于哪个更宽的词。点一个词看它的人数和上下从属（`/terms/$word`）。
 *
 * 词表由后台整理写（`src/corpus/vocabulary.ts`），一个词只判一次。管理员在这一页复查：
 * 多一张判成不是能力的词的表，看得到哪些词在等判定，判得不对的把那一项、那一支或整批
 * 退回重新判定。找词和翻页在服务端做，词、页码和看的是哪一张表写进地址。
 */
type TermSearch = {
	q: string;
	page: ReturnType<typeof pageParam>;
	/** 看判成不是能力的那张表，只有管理员有；看标签时地址上不写 */
	excluded?: true;
	/** 展示形态：默认表格，可切层级树 */
	view?: "tree";
};

function termSearch(search: Record<string, unknown>): TermSearch {
	const excluded = search.excluded === true;
	return {
		q: listQueryText(search.q),
		page: pageParam(search.page),
		...(excluded && { excluded: true }),
		...(!excluded && search.view === "tree" && { view: "tree" as const }),
	};
}

export const Route = createFileRoute("/terms")({
	beforeLoad: ({ context, search }) => {
		if (search.excluded && !context.user?.admin)
			throw redirect({
				search: { ...search, excluded: undefined },
				to: "/terms",
			});
	},
	validateSearch: termSearch,
	loaderDeps: ({ search }) => ({
		excluded: search.excluded ?? false,
		page: search.page,
		q: search.q,
		view: search.view,
	}),
	loader: async ({ deps: { excluded, view, ...query } }) => {
		if (!excluded && view === "tree") {
			return { mode: "tree" as const, items: await termTree() };
		}
		return {
			mode: "table" as const,
			table: await (excluded ? excludedTable : termTable)({ data: query }),
		};
	},
	head: () => ({ meta: [{ title: "技能词典 · 人才搜索" }] }),
	component: Terms,
});

function Terms() {
	const loaded = Route.useLoaderData();
	const { q, excluded = false, view } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { user } = Route.useRouteContext();
	// 开着的是哪一个词。它是子路由的参数，所以宽松地取——没开详情时就是 undefined。
	const { word } = useParams({ strict: false });
	const pending = useListPending("/terms");
	const target = useLocation({
		select: (location) =>
			location.pathname === "/terms" ? termSearch(location.search) : undefined,
		structuralSharing: true,
	});
	const activeExcluded =
		user?.admin && target ? Boolean(target.excluded) : excluded;
	const activeView =
		!activeExcluded && (target?.view ?? view) === "tree" ? "tree" : "table";

	return (
		<AdminPage
			right={
				!activeExcluded && (
					<ToggleGroup
						aria-label="技能词典视图"
						onChange={(next) =>
							void navigate({
								search: {
									q: "",
									page: undefined,
									view: next === "tree" ? "tree" : undefined,
								},
							})
						}
						options={[
							{ value: "table", label: "列表", icon: TableIcon },
							{ value: "tree", label: "层级树", icon: GitBranchIcon },
						]}
						value={activeView}
					/>
				)
			}
			title="技能词典"
		>
			{loaded.mode === "tree" ? (
				<TermTreeView
					items={loaded.items}
					selected={word}
					showPending={Boolean(user?.admin)}
				/>
			) : (
				<TermTable
					activeExcluded={activeExcluded}
					excluded={excluded}
					pending={pending}
					q={q}
					targetQuery={target?.q ?? q}
					rejudge={user?.admin ? rejudge : undefined}
					selected={word}
					table={loaded.table}
				/>
			)}
			{/* 点开的那个词从右侧覆盖（`terms/$word.tsx`），表在底下保持原样 */}
			<Outlet />
		</AdminPage>
	);
}
