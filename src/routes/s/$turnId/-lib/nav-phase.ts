import { type ParsedLocation, useRouterState } from "@tanstack/react-router";
import { onlyMore, type View, validateView, viewChanged } from "./view-params";

type NavPhase = {
	growing: boolean;
	refreshing: boolean;
	replacing: boolean;
};

export type Spot = {
	turn: string;
	view: View;
};

const IDLE: NavPhase = { growing: false, refreshing: false, replacing: false };

export function navPhase(
	loading: boolean,
	next: Spot | undefined,
	prev: Spot | undefined,
): NavPhase {
	if (!loading || !next) return IDLE;
	if (!prev || prev.turn !== next.turn) return { ...IDLE, replacing: true };
	if (onlyMore(next.view, prev.view)) return { ...IDLE, growing: true };
	return { ...IDLE, refreshing: viewChanged(next.view, prev.view) };
}

export type SearchPhase = "understanding" | "searching" | "completing";

export type ListWait = {
	phase: SearchPhase;
	list: "dim" | "skeleton" | "keep";
	since: number | null;
};

export function listWait(
	ai: "understanding" | "completing" | null,
	startedAt: number | null,
	{ refreshing, replacing }: NavPhase,
): ListWait | null {
	if (ai === "understanding")
		return { list: "skeleton", phase: "understanding", since: startedAt };
	if (replacing) return { list: "skeleton", phase: "searching", since: null };
	if (refreshing) return { list: "dim", phase: "searching", since: null };
	if (ai === "completing")
		return { list: "keep", phase: "completing", since: startedAt };
	return null;
}

function spotOf({ pathname, search }: ParsedLocation): Spot | undefined {
	const [, root, turn] = pathname.split("/");
	return root === "s" && turn
		? { turn, view: validateView(search) }
		: undefined;
}

export function useNavPhase(): NavPhase {
	const nav = useRouterState({
		select: (s) => ({
			loading: s.isLoading,
			next: spotOf(s.location),
			prev: s.resolvedLocation && spotOf(s.resolvedLocation),
		}),
	});
	return navPhase(nav.loading, nav.next, nav.prev);
}
