import { useLocation, useRouterState } from "@tanstack/react-router";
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

export function useListPending(path: AdminListPath) {
	return useRouterState({ select: (state) => isListPending(path, state) });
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

export function useTargetQuery(path: AdminListPath): string | undefined {
	return useLocation({
		select: (location) =>
			location.pathname === path ? listQueryText(location.search.q) : undefined,
	});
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
