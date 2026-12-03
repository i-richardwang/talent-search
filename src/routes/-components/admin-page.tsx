import { useLocation, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Block } from "#/components/ui/block";
import { ScrollArea } from "#/components/ui/scroll-area";
import { listQueryText, pageParam } from "#/lib/paging";
import { PageHeader } from "./page-header";

type AdminListPath =
	| "/follow-ups"
	| "/pools"
	| "/data"
	| "/terms"
	| "/audit"
	| "/accounts";

/** 管理与工作区列表页共用的壳：页头支持左/右动作槽位，正文居中限宽单列滚动。 */
export function AdminPage({
	title,
	leadingAction,
	right,
	children,
}: {
	title: ReactNode;
	leadingAction?: ReactNode;
	right?: ReactNode;
	children: ReactNode;
}) {
	return (
		<>
			<PageHeader leadingAction={leadingAction} right={right} title={title} />
			<ScrollArea className="min-h-0 flex-1">
				<main
					className="mx-auto flex w-full max-w-admin flex-col gap-6 px-6 pt-6 pb-32"
					id="main"
					tabIndex={-1}
				>
					{children}
				</main>
			</ScrollArea>
		</>
	);
}

/**
 * 列表页这一刻是不是正停在同一张页上换查询参数（翻页、搜词、切视图或换池）。
 * 打开、关上右侧详情不算——路径变了，列表那一段地址没变；原地刷新也不算——查询参数没变。
 */
export function isListPending(
	path: AdminListPath,
	state: {
		status: string;
		location: { pathname: string; searchStr: string };
		resolvedLocation?: { pathname: string; searchStr: string };
	},
): boolean {
	return (
		state.status === "pending" &&
		state.location.pathname === path &&
		state.resolvedLocation?.pathname === path &&
		state.location.searchStr !== state.resolvedLocation.searchStr
	);
}

/** 原地取下一份列表时，保留已加载的表和空态。 */
export function useListPending(path: AdminListPath) {
	return useRouterState({ select: (state) => isListPending(path, state) });
}

/** 共用列表外框与等待提示。行和分页各自在保留内容的同时暂停操作，空态在 200ms 后轻度调暗。 */
export function ListSurface({
	busy = false,
	children,
}: {
	busy?: boolean;
	children: ReactNode;
}) {
	return (
		<Block
			aria-busy={busy || undefined}
			className="min-w-0 overflow-hidden [&>.ui-empty]:transition-opacity [&>.ui-empty]:duration-150 aria-busy:[&>.ui-empty]:opacity-60 aria-busy:[&>.ui-empty]:delay-200"
			variant="outlined"
		>
			{children}
		</Block>
	);
}

/** 列表页地址里的搜索词与页码。 */
export function listSearchParams(search: Record<string, unknown>) {
	return {
		q: listQueryText(search.q),
		page: pageParam(search.page),
	};
}

/** 停在当前列表页切换参数时，读取目标地址上的搜索词；切往详情或他页时返回 undefined。 */
export function useTargetQuery(path: AdminListPath): string | undefined {
	return useLocation({
		select: (location) =>
			location.pathname === path ? listQueryText(location.search.q) : undefined,
	});
}

/** 列表页一个链接指向的那一页。页码和词总是一起走：换了词，页码就不是同一批行了。 */
export function listSearch(page: number, q: string) {
	return { page: page > 1 ? page : undefined, q };
}

/** 搜索草稿跟随目标地址；已加载的列表可以保留上一份结果。 */
export function useSearchDraft(q: string, scope = "") {
	const [draft, setDraft] = useState(q);
	const [seen, setSeen] = useState({ q, scope });
	if (seen.q !== q || seen.scope !== scope) {
		setSeen({ q, scope });
		setDraft(q);
	}
	return [draft, setDraft] as const;
}
