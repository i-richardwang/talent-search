import type { TurnNotes } from "#/kernel/search/intent";
import { labelsInSentence, type QueryCondition } from "#/kernel/search/query";
import { changesOf, sameConditions } from "#/kernel/search/spec";

export type PastTurn = {
	said: string | null;
	conditions: readonly QueryCondition[];
	notes: TurnNotes | null;
};

const HISTORY_MAX = 12;

function changed(
	base: readonly QueryCondition[],
	next: readonly QueryCondition[],
): string | null {
	const { added, updated, removed } = changesOf(base, next);
	const parts = [
		added.length > 0 ? `加上 ${labelsInSentence(added)}` : null,
		updated.length > 0 ? `调整 ${labelsInSentence(updated)}` : null,
		removed.length > 0 ? `去掉 ${labelsInSentence(removed)}` : null,
	].filter((part) => part !== null);
	return parts.length > 0 ? parts.join("；") : null;
}

function spoken({ says, choices }: TurnNotes): string {
	if (!choices) return `对 HR 说：${says}`;
	const answers = choices.others.map((o) => `「${o.label}」`).join("、");
	return `问 HR：${says} 当时按的是「${choices.current}」，HR 还可以回答${answers}`;
}

function lineOf(turn: PastTurn, base: readonly QueryCondition[] | null) {
	const conditions = turn.conditions;
	if (turn.said === null) {
		if (base && sameConditions(base, conditions))
			return "HR 沿用了原来的条件，没有改动。";
		const what = changed(base ?? [], conditions);
		return what
			? `HR 自己改了条件：${what}。`
			: "HR 自己停用或启用了几条条件。";
	}
	const did = base
		? (changed(base, conditions) ?? "条件没变")
		: conditions.length > 0
			? `按这些条件找：${labelsInSentence(conditions)}`
			: "没有整理出条件";
	return [
		`HR：${turn.said}`,
		`你：${did}。${turn.notes ? spoken(turn.notes) : ""}`,
	].join("\n");
}

export function historyLines(past: readonly PastTurn[]): string[] {
	const lines = past.map((turn, i) =>
		lineOf(turn, i > 0 ? (past[i - 1]?.conditions ?? null) : null),
	);
	if (lines.length <= HISTORY_MAX) return lines;
	const skipped = lines.length - HISTORY_MAX;
	return [
		...lines.slice(0, 1),
		`（中间 ${skipped} 轮从略）`,
		...lines.slice(skipped + 1),
	];
}
