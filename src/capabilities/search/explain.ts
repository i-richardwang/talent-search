import "@tanstack/react-start/server-only";
import { DIMENSIONS } from "#/kernel/dimensions";
import type { ThreadTurn } from "#/kernel/search/explain";
import { ORDINAL_STREAM } from "#/kernel/search/ordinal";
import {
	explainCondition,
	type StreamNames,
} from "#/kernel/search/predicate-explain";
import type { Turn } from "#/kernel/search/turn";
import { db } from "#/platform/db";
import { recordStream } from "#/platform/db/schema";

async function streamNames(): Promise<StreamNames> {
	const rows = await db
		.select({ stream: recordStream.stream, label: recordStream.label })
		.from(recordStream);
	return new Map([
		[ORDINAL_STREAM.level, DIMENSIONS.level.label],
		[ORDINAL_STREAM.education, DIMENSIONS.education.label],
		...rows.map((r) => [r.stream, r.label] as const),
	]);
}

export async function explainThread(thread: Turn[]): Promise<ThreadTurn[]> {
	const streams = await streamNames();
	return thread.map((turn) => ({
		...turn,
		explained: Object.fromEntries(
			(turn.spec?.conditions ?? []).map((c) => [
				c.id,
				explainCondition(c, streams),
			]),
		),
	}));
}
