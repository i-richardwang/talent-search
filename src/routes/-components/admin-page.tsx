import {
	type RegisteredRouter,
	type RouteById,
	useRouter,
	useRouterState,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Block } from "#/components/ui/block";
import { ScrollArea } from "#/components/ui/scroll-area";
import { listQueryText, pageParam } from "#/kernel/paging";
import { cn } from "#/kernel/utils";
import { PageHeader } from "./page-header";

type AdminListPath =
	| "/follow-ups"
	| "/candidates"
	| "/data"
	| "/terms"
	| "/audit"
	| "/accounts";

export function AdminPage({
	title,
	right,
	fill = false,
	children,
}: {
	title: ReactNode;
	right?: ReactNode;
	fill?: boolean;
	children: ReactNode;
}) {
	return (
		<>
			<PageHeader right={right} title={title} />
			<AdminBody fill={fill}>{children}</AdminBody>
		</>
	);
}

export function AdminBody({
	fill = false,
	children,
}: {
	fill?: boolean;
	children: ReactNode;
}) {
	return (
		<ScrollArea className="min-h-0 flex-1">
			<main
				className={cn(
					"mx-auto flex w-full flex-col gap-6 px-6 pt-6 pb-32",
					!fill && "max-w-admin",
				)}
				id="main"
				tabIndex={-1}
			>
				{children}
			</main>
		</ScrollArea>
	);
}

type SearchOf<Path extends AdminListPath> = RouteById<
	RegisteredRouter["routeTree"],
	Path
>["types"]["fullSearchSchema"];

/**
 * 列表正在换成的搜索与分页条件，没有在换时为 undefined。
 * 比的是列表这条路由自己的加载键：打开着哪条详情、换了哪个详情参数都不算。
 */
export function useListTarget<Path extends AdminListPath>(path: Path) {
	const router = useRouter();
	const search = useRouterState({
		select: (state): object | undefined => {
			if (state.status !== "pending") return undefined;
			const listed = (match: { routeId: string }) => match.routeId === path;
			const shown = state.matches.find(listed);
			const next = router.matchRoutes(state.location).find(listed);
			return shown && next && shown.id !== next.id ? next.search : undefined;
		},
	});
	return search as SearchOf<Path> | undefined;
}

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
			className="min-w-0 overflow-hidden"
			variant="outlined"
		>
			{children}
		</Block>
	);
}

export function listSearchParams(search: Record<string, unknown>) {
	return {
		q: listQueryText(search.q),
		page: pageParam(search.page),
	};
}

export function listSearch(page: number, q: string) {
	return { page: page > 1 ? page : undefined, q };
}

export function useSearchDraft(q: string, scope = "") {
	const [draft, setDraft] = useState(q);
	const [seen, setSeen] = useState({ q, scope });
	if (seen.q !== q || seen.scope !== scope) {
		setSeen({ q, scope });
		setDraft(q);
	}
	return [draft, setDraft] as const;
}
