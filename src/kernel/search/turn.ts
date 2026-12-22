import type { AttemptFault } from "./attempt-fault";
import type { TurnNotes } from "./intent";
import type { SearchSpec } from "./spec";
import type { TraceStep } from "./trace";

export type SearchMode = "conversation" | "keyword";

export type Turn = {
	id: string;
	mode: SearchMode;
	title: string | null;
	said: string | null;
	/** null 表示模型理解尚未完成 */
	spec: SearchSpec | null;
	notes: TurnNotes | null;
	trace: TraceStep[] | null;
	startedAt: number | null;
	fault: AttemptFault | null;
	settled: boolean;
	at: number;
};

export type Progress = { trace: TraceStep[]; startedAt: number | null };

/** 理解进度流里的事件：每一步，以及最后理解完成或没有完成。 */
export type CompileStreamEvent =
	| { type: "step"; step: TraceStep }
	| { type: "settled" }
	| { type: "failed"; fault: AttemptFault };

export type RecentSearch = {
	rootTurnId?: string;
	createdAt?: string;
	turnId: string;
	spec: SearchSpec | null;
	status: "working" | "failed" | null;
	title: string | null;
	/** 距末轮写入的秒数，在数据库侧计算以保证 SSR 与水合一致 */
	ageSeconds: number;
	at: string;
};

export type RecentPage = {
	rows: RecentSearch[];
	total: number;
	next: string | null;
};
