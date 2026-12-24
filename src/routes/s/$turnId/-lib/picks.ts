import { useCallback, useMemo, useReducer, useRef } from "react";
import { useViewerPermissions } from "#/components/viewer-permissions";
import type { RosterView } from "#/kernel/search/params";
import type { Claim } from "#/kernel/search/query";
import type {
	Listing,
	RankedResult,
	ResultPerson,
	SearchResult,
} from "#/kernel/search/result";
import { type ClaimLine, claimLines } from "./claim-lines";

export type Pick = { personId: string; name: string; rank: number };

/** 选人只为加入清单或交给AI 助手，两样都用不了时不给选择框。 */
export function usePicking() {
	const { abilities, copilot } = useViewerPermissions();
	const collect = abilities["list:write"];
	return { enabled: collect || copilot, collect };
}

type Row = {
	person: ResultPerson;
	lines: ClaimLine[];
	verification?: RankedResult["verification"];
	pick: Pick;
};

const NONE: ReadonlyMap<string, Pick> = new Map();

type Listed = { pick: Pick };

type Selection = {
	turnId: string;
	view: RosterView;
	rows: readonly Listed[];
	/** 只算眼前这份名单里选的人；名单与不符的人各选各的。 */
	picked: ReadonlyMap<string, Pick>;
	/** 在另一份名单里选过的人，切回去时还在。 */
	aside: ReadonlyMap<string, Pick>;
};

type Action =
	| {
			type: "show";
			turnId: string;
			view?: RosterView;
			rows: readonly Listed[];
	  }
	| { type: "check"; ids: readonly string[] }
	| { type: "toggle"; personId: string }
	/** from 是他原先所在的名单，缺省为眼前这份。 */
	| { type: "remove"; personId: string; from?: RosterView }
	| { type: "pickRange"; from: number; to: number }
	| { type: "clear" };

function withAll(
	old: ReadonlyMap<string, Pick>,
	rows: readonly Listed[],
): ReadonlyMap<string, Pick> {
	const next = new Map(old);
	for (const { pick } of rows) next.set(pick.personId, pick);
	return next;
}

export function opened(
	turnId: string,
	rows: readonly Listed[],
	view: RosterView = "roster",
): Selection {
	return { aside: NONE, picked: NONE, rows, turnId, view };
}

function without(
	picked: ReadonlyMap<string, Pick>,
	personId: string,
): ReadonlyMap<string, Pick> {
	const rest = new Map(picked);
	rest.delete(personId);
	return rest;
}

export function select(state: Selection, action: Action): Selection {
	switch (action.type) {
		case "show": {
			const { view = state.view } = action;
			if (action.turnId !== state.turnId)
				return opened(action.turnId, action.rows, view);
			if (view !== state.view)
				return select(
					{ ...state, view, picked: state.aside, aside: state.picked },
					action,
				);
			const { rows } = action;
			if (state.picked.size === 0) return { ...state, rows };
			const picked = new Map(state.picked);
			for (const { pick } of rows)
				if (state.picked.has(pick.personId)) picked.set(pick.personId, pick);
			return { ...state, picked, rows };
		}
		case "check": {
			const on = new Set(action.ids);
			const listed = new Map(state.rows.map((r) => [r.pick.personId, r.pick]));
			const picked = new Map(
				[...state.picked].filter(([id]) => !listed.has(id) || on.has(id)),
			);
			for (const id of on) {
				const pick = listed.get(id);
				if (pick) picked.set(id, pick);
			}
			return { ...state, picked };
		}
		case "toggle": {
			const picked = new Map(state.picked);
			if (picked.delete(action.personId)) return { ...state, picked };
			const pick = state.rows.find(
				(r) => r.pick.personId === action.personId,
			)?.pick;
			if (!pick) return state;
			picked.set(action.personId, pick);
			return { ...state, picked };
		}
		case "remove": {
			const { personId, from = state.view } = action;
			const list = from === state.view ? "picked" : "aside";
			return state[list].has(personId)
				? { ...state, [list]: without(state[list], personId) }
				: state;
		}
		case "pickRange":
			return {
				...state,
				picked: withAll(
					state.picked,
					state.rows.slice(action.from, action.to + 1),
				),
			};
		case "clear":
			return { ...state, picked: NONE };
	}
}

function rowOf(
	e: ResultPerson,
	ranked: RankedResult | null,
	rank: number,
	claims: Claim[],
): Row {
	return {
		person: e,
		lines: claimLines(ranked, claims),
		verification: ranked?.verification,
		pick: { personId: e.personId, name: e.name, rank },
	};
}

// 保持稳定引用，避免没有名单时反复重算选中态
const NOBODY: readonly SearchResult[] = [];
const NO_CLAIMS: Claim[] = [];

/** 选中态仅存于内存（不写入 URL 以免污染历史栈），切换搜索轮次时自动清空。 */
export function usePicks(
	turnId: string,
	listing: Listing | null,
	view: RosterView = "roster",
) {
	const results = listing?.results ?? NOBODY;
	const claims = listing?.claims ?? NO_CLAIMS;
	const rows = useMemo(
		() =>
			results.map((r, i) =>
				rowOf(r.person, "verification" in r ? r : null, i + 1, claims),
			),
		[results, claims],
	);

	// 渲染期同步对齐 turnId/rows，避免新名单首帧闪现旧选中数
	const [state, dispatch] = useReducer(select, opened(turnId, rows, view));
	if (state.turnId !== turnId || state.view !== view || state.rows !== rows)
		dispatch({ rows, turnId, type: "show", view });
	const { picked } = state;

	const shownIds = useMemo(() => rows.map((r) => r.pick.personId), [rows]);

	// 仅传入当前名单可见的已选项，否则表头全选框会因隐藏项始终呈半选态
	const shownPicked = useMemo(
		() => shownIds.filter((id) => picked.has(id)),
		[picked, shownIds],
	);

	const setShown = useCallback(
		(ids: string[]) => dispatch({ ids, type: "check" }),
		[],
	);

	const anchor = useRef<{ turnId: string; personId: string } | null>(null);

	const toggle = useCallback(
		(personId: string) => {
			anchor.current = { personId, turnId };
			dispatch({ personId, type: "toggle" });
		},
		[turnId],
	);

	const remove = useCallback(
		(personId: string, from?: RosterView) =>
			dispatch({ from, personId, type: "remove" }),
		[],
	);

	/** 处理选择框点击；触发 Shift 范围连选时返回 true，由调用方阻止默认单选切换。 */
	const pointAt = useCallback(
		(personId: string, shift: boolean) => {
			const last = anchor.current?.turnId === turnId ? anchor.current : null;
			anchor.current = { personId, turnId };
			const from = rows.findIndex((r) => r.pick.personId === last?.personId);
			const to = rows.findIndex((r) => r.pick.personId === personId);
			if (!shift || from < 0 || to < 0) return false;
			dispatch({
				from: Math.min(from, to),
				to: Math.max(from, to),
				type: "pickRange",
			});
			return true;
		},
		[rows, turnId],
	);

	const clear = useCallback(() => {
		anchor.current = null;
		dispatch({ type: "clear" });
	}, []);

	return {
		clear,
		picked,
		pointAt,
		remove,
		rows,
		setShown,
		shownIds,
		shownPicked,
		toggle,
	};
}

export type Picks = ReturnType<typeof usePicks>;
