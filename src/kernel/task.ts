import type { TablePage } from "./paging";

export const TASK_KINDS = ["sync", "derive", "review"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const AUTOMATIC_TRIGGERS = ["schedule", "result", "import"] as const;
export const TASK_TRIGGERS = [...AUTOMATIC_TRIGGERS, "admin", "cli"] as const;
export type TaskTrigger = (typeof TASK_TRIGGERS)[number];

/** 任务页上的运行状态；租约过期（进程没了）的运行读出来是 interrupted。 */
export const TASK_STATUSES = [
	"running",
	"done",
	"stopped",
	"failed",
	"interrupted",
] as const;

export type TaskOrigin =
	| { trigger: "admin"; requestEventId: number }
	| { trigger: Exclude<TaskTrigger, "admin">; requestEventId?: never };

export type Rejudge =
	| { scope: "term"; word: string; branch: boolean }
	| { scope: "excluded" }
	| { scope: "all" };

export function rejudgeOf(raw: unknown): Rejudge | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { scope, word, branch } = raw as Record<string, unknown>;
	if (scope === "excluded" || scope === "all") return { scope };
	if (scope === "term" && typeof word === "string" && word !== "")
		return { branch: branch === true, scope, word };
	return null;
}

export type DeriveProgress = {
	total: number;
	done: number;
	extractDone: number;
	alignDone: number | null;
	externalPending?: number;
};

export type Judge = "model" | "external" | "off";

export type TaskOutcome = (typeof TASK_STATUSES)[number];

/** 时刻与耗时在数据库侧统一计算，避免服务端与客户端时区或时钟差异引发 React 水合不一致。 */
export type TaskRunView = {
	id: number;
	trigger: TaskTrigger | null;
	requestedBy: string | null;
	processed: number | null;
	kind: TaskKind;
	source: string;
	startedAt: string;
	ageSeconds: number;
	seconds: number | null;
	error: string | null;
	outcome: TaskOutcome;
};

export type TaskLane = {
	kind: TaskKind;
	latest: TaskRunView | null;
	runs: TablePage<TaskRunView>;
	derivation?: { progress: DeriveProgress; automatic: boolean };
};

export type TaskPages = Partial<Record<TaskKind, number>>;

export type TaskLog = Pick<
	TaskRunView,
	"kind" | "source" | "startedAt" | "trigger" | "processed" | "requestedBy"
> & { log: string[] };
