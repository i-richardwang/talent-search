import "@tanstack/react-start/server-only";
import { saveVerdicts } from "#/capabilities/search/judged";
import {
	loadVerificationPlan,
	type PlannedClaim,
	type VerificationPlan,
	type VerifySelection,
} from "#/capabilities/search/verify";
import { type Gate, gate } from "#/kernel/concurrent";
import type { SearchFilters } from "#/kernel/search/params";
import {
	claimStanding,
	type SegmentVerdict,
	type Standing,
	standingOf,
	type VerifyCounts,
	type VerifyProgress,
} from "#/kernel/search/verification";
import { verificationConcurrency } from "#/platform/ai/router";
import { assessSegments, SHARED_BATCH_SEGMENTS } from "./assess";

/** 带原文的候选人每人至少占一次请求；一组按这个基数切分，既能饱和并发，又能及早落盘和报进度。 */
const SLICE_REQUESTS = 8;

/**
 * 按预计请求数切分：无原文的短段最多 12 段合一批（每人计 1/12 次请求），
 * 凑满并发波次后再切下一组，避免结构化候选人被切得过碎、并发空转。
 */
function slicesOf(
	people: VerificationPlan["people"],
	pass: number,
): VerificationPlan["people"][] {
	const width = Math.max(1, pass);
	const target = Math.max(SLICE_REQUESTS, width * 2);
	const maxPeople = SHARED_BATCH_SEGMENTS * width;
	const slices: VerificationPlan["people"][] = [];
	let current: VerificationPlan["people"] = [];
	let weight = 0;
	for (const person of people) {
		const described = person.claims.some((c) =>
			c.pending.some((s) => s.hasDescription),
		);
		const cost = described ? 1 : 1 / SHARED_BATCH_SEGMENTS;
		if (
			current.length > 0 &&
			(weight + cost > target || current.length >= maxPeople)
		) {
			slices.push(current);
			current = [];
			weight = 0;
		}
		current.push(person);
		weight += cost;
	}
	if (current.length > 0) slices.push(current);
	return slices;
}

type Watch = {
	signal?: AbortSignal;
	onProgress?: (progress: VerifyProgress) => void;
};

export async function verifyTurn(
	ownerId: string,
	turnId: string,
	selection: VerifySelection,
	{ filters, ...watch }: Watch & { filters?: SearchFilters } = {},
): Promise<VerifyCounts | null> {
	const plan = await loadVerificationPlan(ownerId, turnId, selection, filters);
	return plan?.ready ? verifyPlan(plan, watch) : null;
}

/** 按核验先后一组一组地读；中止后立即停手，已存下的结论照样有效。 */
export async function verifyPlan(
	plan: VerificationPlan,
	{ signal, onProgress }: Watch = {},
): Promise<VerifyCounts> {
	const { people, settled } = plan;
	const cached = settled.confirmed + settled.excluded;
	const progress: VerifyProgress = {
		done: cached,
		total: cached + people.length,
		...settled,
		failed: 0,
	};
	const pass = verificationConcurrency().pass;
	const limit = gate(() => verificationConcurrency().pass);
	onProgress?.({ ...progress });
	for (const slice of slicesOf(people, pass)) {
		if (signal?.aborted) break;
		const readers = slice.map(readerOf);
		try {
			await readSlice(plan, readers, limit, signal);
		} catch (error) {
			if (signal?.aborted) break;
			throw error;
		}
		for (const reader of readers) {
			progress.done++;
			progress[reader.outcome()]++;
		}
		onProgress?.({ ...progress });
	}
	return {
		verified: progress.done - cached - progress.failed,
		cached,
		failed: progress.failed,
	};
}

/** 一个人在这次核验里读到哪了。 */
function readerOf({ claims }: VerificationPlan["people"][number]) {
	const read = new Map<PlannedClaim, Map<number, SegmentVerdict>>();
	let failed = false;
	const standing = (): Standing =>
		standingOf(
			claims.map((claim) =>
				claimStanding(
					claim.mode,
					claim.segments.map(({ experienceId, result }) => {
						const known = result ?? read.get(claim)?.get(experienceId);
						return {
							verdict: known?.verdict ?? null,
							score: known?.score ?? null,
						};
					}),
				),
			),
		);
	return {
		claims,
		conclude(claim: PlannedClaim, id: number, result: SegmentVerdict) {
			const known = read.get(claim) ?? new Map<number, SegmentVerdict>();
			read.set(claim, known.set(id, result));
		},
		fail() {
			failed = true;
		},
		/** 已经不符的不必再读，读失败的留给下一次。 */
		going: () => !failed && standing() !== "excluded",
		outcome(): "confirmed" | "excluded" | "failed" {
			if (standing() === "excluded") return "excluded";
			return failed ? "failed" : "confirmed";
		},
	};
}

type Reader = ReturnType<typeof readerOf>;

/**
 * 先读决定去留的条件，要读的段少的在前：一条不符就不再读这个人其余的条件；
 * 留下来的人再读加分项，加分项互不影响，同时读。
 */
async function readSlice(
	plan: VerificationPlan,
	readers: readonly Reader[],
	limit: Gate,
	signal?: AbortSignal,
) {
	const conditions = (readers[0]?.claims ?? []).map(({ mode }, at) => ({
		at,
		mode,
		segments: readers.reduce(
			(n, { claims }) => n + (claims[at]?.pending.length ?? 0),
			0,
		),
	}));
	const read = (at: number) =>
		readCondition(
			plan,
			readers.filter((r) => r.going()),
			at,
			limit,
			signal,
		);
	const constraints = conditions
		.filter((c) => c.mode !== "boost")
		.sort((a, b) => a.segments - b.segments);
	for (const { at } of constraints) await read(at);
	await Promise.all(
		conditions.filter((c) => c.mode === "boost").map(({ at }) => read(at)),
	);
}

async function readCondition(
	{ version, force }: VerificationPlan,
	readers: readonly Reader[],
	at: number,
	limit: Gate,
	signal?: AbortSignal,
) {
	const asked = readers.flatMap((reader) => {
		const claim = reader.claims[at];
		return (claim?.pending ?? []).map((segment) => ({
			reader,
			claim: claim as PlannedClaim,
			segment,
		}));
	});
	const [first] = asked;
	if (!first) return;
	const { label, criterion } = first.claim;
	try {
		const answers = await assessSegments(
			{ version, label, criterion, segments: asked.map((a) => a.segment) },
			{ signal, limit },
		);
		signal?.throwIfAborted();
		const answered = asked.flatMap((ask, i) => {
			const result = answers[i];
			if (result) return [{ ...ask, result }];
			ask.reader.fail();
			return [];
		});
		const saved = await saveVerdicts(
			answered.map(({ segment, result }) => ({
				content: segment.content,
				criterion,
				...result,
			})),
			version,
			{ overwrite: force },
		);
		for (const [i, { reader, claim, segment, result }] of answered.entries())
			reader.conclude(claim, segment.experienceId, saved[i] ?? result);
	} catch {
		signal?.throwIfAborted();
		for (const { reader } of asked) reader.fail();
	}
}
