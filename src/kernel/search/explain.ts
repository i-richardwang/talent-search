import type { Turn } from "./turn";

type Work = { criterion: string } | { written: Piece[] };

export type Piece = { tag: string } | { word: string };

export type Row =
	| { kind: "fact"; field: string; value: Piece[] }
	| { kind: "unclear" }
	| { kind: "nested"; head: string; options: Option[] };

export type Option = { lead: string | null; rows: Row[] };

export type ConditionExplained = {
	work: Work | null;
	options: Option[];
	months: number | null;
};

export type ThreadTurn = Turn & {
	explained: Record<string, ConditionExplained>;
};
