export const TASK_KINDS = ["sync", "derive", "review"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const AUTOMATIC_TRIGGERS = ["schedule", "result", "import"] as const;
export const TASK_TRIGGERS = [...AUTOMATIC_TRIGGERS, "admin", "cli"] as const;
export type TaskTrigger = (typeof TASK_TRIGGERS)[number];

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
