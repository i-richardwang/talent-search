import "@tanstack/react-start/server-only";
import type { DbExecutor } from "#/db/snapshot";
import { concurrently, gate } from "#/lib/concurrent";
import { probe as probeQuery } from "#/search/execute";
import type { Query, QueryCondition } from "#/search/query";
import type { TraceStep } from "#/search/trace";
import { positiveInt } from "./endpoint";
import { saveVerdicts, segmentTexts } from "./judged";
import {
	READ_BATCH,
	READ_PARALLEL,
	type SegmentBatch,
	segmentBatches,
} from "./segment-batches";

export const READ_MAX = positiveInt(process.env.LLM_READ_MAX, 2560);
const DESCRIPTION_READ_MAX = Math.max(1, Math.floor(READ_MAX / 4));

/** 记录进度时核验运行归属，本步产生的写入共用该事务。 */
export type RecordStep = (
	step: TraceStep,
	persist?: (store: DbExecutor) => Promise<void>,
) => Promise<void>;

export type Batch = SegmentBatch & { label: string };

/** 返回符合条件的 1-based 段编号列表（须均属于本批）。 */
export type Judge = (
	batch: Batch,
	abortSignal?: AbortSignal,
) => Promise<number[]>;

export async function trial(query: Query, rootTurnId: string) {
	const result = await probeQuery(query, rootTurnId);
	const byId = new Map(query.conditions.map((c) => [c.id, c]));
	return {
		conditions: result.conditions.flatMap(({ id, people, problem }) => {
			const condition = byId.get(id);
			return condition && !condition.off
				? [{ condition, people, problem }]
				: [];
		}),
		total: result.total,
		candidates: result.candidates,
		overflow: query.conditions
			.filter((c) => result.overflow.includes(c.id))
			.map((c) => c.label),
		unconfirmed: result.unconfirmed,
	};
}

export type Trial = Awaited<ReturnType<typeof trial>>;

export type Reading =
	| {
			kind: "read";
			conditions: { label: string; read: number; fits: number }[];
			left: number;
			room: number;
	  }
	| { kind: "unlisted"; tried: Trial };

type Unconfirmed = Trial["unconfirmed"];

type Part = {
	condition: QueryCondition;
	criterion: string;
	experienceIds: number[];
};

function waveOf(unconfirmed: Unconfirmed, room: number): Part[] {
	const open = new Map<string, Part>();
	const parts: Part[] = [];
	for (const { condition, experienceId } of unconfirmed) {
		const criterion = condition.seek?.criterion;
		if (!criterion) continue;
		let part = open.get(condition.id);
		if (!part || part.experienceIds.length === READ_BATCH) {
			part = { condition, criterion, experienceIds: [] };
			open.set(condition.id, part);
			parts.push(part);
		}
		part.experienceIds.push(experienceId);
	}
	const wave: Part[] = [];
	let taken = 0;
	for (const part of parts.slice(0, READ_PARALLEL)) {
		const experienceIds = part.experienceIds.slice(0, room - taken);
		if (experienceIds.length === 0) break;
		wave.push({ ...part, experienceIds });
		taken += experienceIds.length;
	}
	return wave;
}

type Planned = { condition: QueryCondition; batch: Batch; contents: string[] };

function batchesOf(
	parts: Part[],
	texts: Awaited<ReturnType<typeof segmentTexts>>,
): Planned[] {
	const batches: Planned[] = [];
	for (const { condition, criterion, experienceIds } of parts) {
		const input = experienceIds.map((id) => {
			const segment = texts.get(id);
			if (!segment) throw new Error("候选人的经历刚有变动，这一次没有读完");
			return segment;
		});
		for (const { batch, entries } of segmentBatches(
			{ label: condition.label, criterion },
			input,
		)) {
			batches.push({
				condition,
				batch,
				contents: entries.map((s) => s.content),
			});
			if (batches.length === READ_PARALLEL) return batches;
		}
	}
	return batches;
}

export function reader({
	rootTurnId,
	record,
	judge,
}: {
	rootTurnId: string;
	record: RecordStep;
	judge: Judge;
}) {
	let concluded = 0;
	let descriptionConcluded = 0;
	const room = (unconfirmed?: Unconfirmed) => {
		const left = READ_MAX - concluded;
		if (unconfirmed?.length && unconfirmed.every((u) => u.fallback))
			return Math.min(left, DESCRIPTION_READ_MAX - descriptionConcluded);
		return left;
	};
	// 串行化并发 read 调用，防止同一段被重复判定并重复消耗配额
	const serial = gate(1);

	async function read(
		query: Query,
		abortSignal?: AbortSignal,
	): Promise<Reading> {
		const tally = new Map<
			string,
			{ label: string; read: number; fits: number }
		>();
		for (;;) {
			const tried = await trial(query, rootTurnId);
			if (tried.total === null) return { kind: "unlisted", tried };
			const left = tried.unconfirmed.length;
			const primary = tried.unconfirmed.filter((u) => !u.fallback);
			const fallback = primary.length === 0;
			const available = room(tried.unconfirmed);
			const parts = waveOf(fallback ? tried.unconfirmed : primary, available);
			if (parts.length === 0)
				return {
					kind: "read",
					conditions: [...tally.values()],
					left,
					room: available,
				};
			const texts = await segmentTexts(rootTurnId, [
				...new Set(parts.flatMap((part) => part.experienceIds)),
			]);
			const wave = batchesOf(parts, texts);
			await record({
				at: Date.now(),
				tool: "read",
				segments: wave.reduce((n, { contents }) => n + contents.length, 0),
				left,
			});
			await concurrently(
				wave,
				READ_PARALLEL,
				async ({ condition, batch, contents }) => {
					const chosen = new Set(await judge(batch, abortSignal));
					await record(
						{
							at: Date.now(),
							tool: "judge",
							fits: chosen.size,
							unfit: contents.length - chosen.size,
						},
						(store) =>
							saveVerdicts(
								rootTurnId,
								contents.map((content, i) => ({
									criterion: batch.criterion,
									content,
									fits: chosen.has(i + 1),
								})),
								store,
							),
					);
					concluded += contents.length;
					if (fallback) descriptionConcluded += contents.length;
					const counted = tally.get(condition.id) ?? {
						label: condition.label,
						read: 0,
						fits: 0,
					};
					tally.set(condition.id, counted);
					counted.read += contents.length;
					counted.fits += chosen.size;
				},
			);
		}
	}

	return {
		read: (query: Query, abortSignal?: AbortSignal) =>
			serial(() => {
				abortSignal?.throwIfAborted();
				return read(query, abortSignal);
			}),
		room,
		/** 本轮已写入结论的段数，用作 probe 缓存失效因子。 */
		concluded: () => concluded,
	};
}

export type Reader = ReturnType<typeof reader>;
