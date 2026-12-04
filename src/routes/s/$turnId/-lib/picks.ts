import { useCallback, useMemo, useReducer, useRef } from "react";
import type { ExportRow } from "#/lib/export";
import type { Claim } from "#/search/query";
import type {
	RankedResult,
	ResultPerson,
	SearchOutcome,
} from "#/search/result";
import { type ClaimLine, claimLines } from "./claim-lines";
import { evidenceText } from "./evidence";

export type Pick = ExportRow;

type Row = {
	person: ResultPerson;
	lines: ClaimLine[];
	pick: Pick;
};

const NONE: ReadonlyMap<string, Pick> = new Map();

type Listed = { pick: Pick };

type Selection = {
	turnId: string;
	rows: readonly Listed[];
	picked: ReadonlyMap<string, Pick>;
	/** 「选择全部」触发分页加载时为 true，下一批名单到达后自动全选。 */
	sweeping: boolean;
};

type Action =
	| { type: "show"; turnId: string; rows: readonly Listed[] }
	| { type: "check"; ids: readonly string[] }
	| { type: "toggle"; personId: string }
	| { type: "remove"; personId: string }
	| { type: "pickAll"; more: boolean }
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

export function opened(turnId: string, rows: readonly Listed[]): Selection {
	return { picked: NONE, rows, sweeping: false, turnId };
}

export function select(state: Selection, action: Action): Selection {
	switch (action.type) {
		case "show": {
			if (action.turnId !== state.turnId)
				return opened(action.turnId, action.rows);
			const { rows } = action;
			if (!state.sweeping && state.picked.size === 0) return { ...state, rows };
			const picked = new Map(state.picked);
			for (const { pick } of rows)
				if (state.sweeping || picked.has(pick.personId))
					picked.set(pick.personId, pick);
			return { ...state, picked, rows, sweeping: false };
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
			if (!state.picked.has(action.personId)) return state;
			const picked = new Map(state.picked);
			picked.delete(action.personId);
			return { ...state, picked };
		}
		case "pickAll":
			return {
				...state,
				picked: withAll(state.picked, state.rows),
				sweeping: action.more,
			};
		case "pickRange":
			return {
				...state,
				picked: withAll(
					state.picked,
					state.rows.slice(action.from, action.to + 1),
				),
			};
		case "clear":
			return { ...state, picked: NONE, sweeping: false };
	}
}

function rowOf(
	e: ResultPerson,
	ranked: RankedResult | null,
	rank: number,
	claims: Claim[],
): Row {
	const lines = claimLines(ranked, claims);
	return {
		person: e,
		lines,
		pick: {
			empId: e.empId,
			accessKey: e.accessKey,
			talentType: e.talentType,
			curDept: e.curDept,
			curTitle: e.curTitle,
			curLevel: e.curLevel,
			recentCompany: e.recentCompany,
			recentTitle: e.recentTitle,
			ownerName: e.talentType === "外部候选人" ? e.ownerName : undefined,
			touchIntent: e.touchIntent,
			lastTouchedAt: e.lastTouchedAt,
			nextFollowUpAt: e.nextFollowUpAt,
			personId: e.personId,
			evidence: lines.map(({ found }) =>
				found ? evidenceText(found.evidence, found.basis) : null,
			),
			name: e.name,
			rank,
		},
	};
}

/** 选中态仅存于内存（不写入 URL 以免污染历史栈），切换搜索轮次时自动清空。 */
export function usePicks(turnId: string, outcome: SearchOutcome) {
	const rows = useMemo(
		() =>
			outcome.order === "person"
				? outcome.results.map((r, i) =>
						rowOf(r.person, null, i + 1, outcome.claims),
					)
				: outcome.results.map((r, i) =>
						rowOf(r.person, r, i + 1, outcome.claims),
					),
		[outcome.order, outcome.results, outcome.claims],
	);

	// 渲染期同步对齐 turnId/rows，避免新名单首帧闪现旧选中数
	const [state, dispatch] = useReducer(select, opened(turnId, rows));
	if (state.turnId !== turnId || state.rows !== rows)
		dispatch({ rows, turnId, type: "show" });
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
		(personId: string) => dispatch({ personId, type: "remove" }),
		[],
	);

	const pickAll = useCallback(
		(more: boolean) => dispatch({ more, type: "pickAll" }),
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
		pickAll,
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
