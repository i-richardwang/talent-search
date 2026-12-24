import "@tanstack/react-start/server-only";
import { saveVerdicts } from "#/capabilities/search/judged";
import { verdictKey } from "#/capabilities/search/verdict";
import {
	loadVerificationPlan,
	type PlannedClaim,
	type VerificationPlan,
	type VerifySelection,
} from "#/capabilities/search/verify";
import {
	concurrently,
	type Gate,
	gate,
	lanes,
	type Seats,
} from "#/kernel/concurrent";
import type { SearchFilters } from "#/kernel/search/params";
import {
	claimsVerified,
	type SegmentVerdict,
	standingOf,
	type VerifyCounts,
	type VerifyProgress,
	type VerifyWindow,
} from "#/kernel/search/verification";
import { verificationConcurrency } from "#/platform/ai/router";
import {
	type Assessor,
	assessorOf,
	batchesOf,
	judgedOf,
	sharedRedactor,
} from "./assess";

type Watch = {
	signal?: AbortSignal;
	/** window 只随第一次进度给出。 */
	onProgress?: (progress: VerifyProgress, window?: VerifyWindow) => void;
};

type Verification = {
	ready: true;
	run: (watch?: Watch) => Promise<VerifyCounts>;
	/** 不打算开始了：让出已经排上的位置。 */
	cancel: () => void;
};

/** 同一个人的重新核验按到达的先后排队：先点的先写完，不会反过来盖住后点的那一次。 */
const rereads = lanes();

/**
 * 取好要读的经历，等调用方开始。重新核验在取数之前就排好队，取数快慢不改变先后；
 * 拿到之后必须 run 或 cancel，否则后来的人一直等着。
 */
export async function openVerification(
	ownerId: string,
	turnId: string,
	selection: VerifySelection,
	filters?: SearchFilters,
): Promise<Verification | { ready: false } | null> {
	const seats =
		selection.mode === "people" && selection.force
			? rereads(selection.personIds)
			: undefined;
	const cancel = () => seats?.leave();
	try {
		const plan = await loadVerificationPlan(
			ownerId,
			turnId,
			selection,
			filters,
		);
		if (plan?.ready)
			return {
				ready: true,
				run: (watch = {}) => verifyPlan(plan, watch, seats).finally(cancel),
				cancel,
			};
		cancel();
		return plan;
	} catch (error) {
		cancel();
		throw error;
	}
}

export async function verifyTurn(
	ownerId: string,
	turnId: string,
	selection: VerifySelection,
	{ filters, ...watch }: Watch & { filters?: SearchFilters } = {},
): Promise<VerifyCounts | null> {
	const opened = await openVerification(ownerId, turnId, selection, filters);
	return opened?.ready ? opened.run(watch) : null;
}

type Ask = PlannedClaim["pending"][number] & { reader: Reader; at: number };

/** 一个人在这次核验里读到哪了。去留只按与名单同一套算法判断，这里不另立规则。 */
class Reader {
	private readonly read: Map<number, SegmentVerdict>[];
	private readonly waiting: Set<Ask>[];
	private verified: ReturnType<typeof claimsVerified>;
	private failed = false;
	/** 已发出、还没有下文的段数。 */
	inFlight = 0;

	constructor(
		readonly personId: string,
		private readonly claims: readonly PlannedClaim[],
	) {
		this.read = claims.map(() => new Map());
		this.verified = claimsVerified(claims);
		this.waiting = claims.map(
			({ pending }, at) =>
				new Set(pending.map((s) => ({ ...s, reader: this, at }))),
		);
	}

	/** 同一判据和内容共用结论，须同时更新所有引用它的条件。 */
	conclude(ask: Ask, result: SegmentVerdict) {
		const wasUnread = standingOf(this.verified) === "unread";
		for (const [at, { criterion, pending }] of this.claims.entries()) {
			if (criterion !== this.claims[ask.at]?.criterion) continue;
			for (const { content, experienceId } of pending)
				if (content === ask.content) this.read[at]?.set(experienceId, result);
			for (const same of this.asks(at))
				if (same.content === ask.content) this.waiting[at]?.delete(same);
		}
		this.verified = claimsVerified(
			this.claims.map((claim, i) => ({
				...claim,
				segments: claim.segments.map((segment) => ({
					...segment,
					result:
						segment.result ?? this.read[i]?.get(segment.experienceId) ?? null,
				})),
			})),
		);
		return wasUnread && standingOf(this.verified) === "confirmed";
	}

	fail() {
		this.failed = true;
	}

	get excluded() {
		return standingOf(this.verified) === "excluded";
	}

	/**
	 * 眼下该读哪几条：先读决定去留的，按 order 一条定了再读下一条；
	 * 留下来的人再读加分项，几条互不影响，同时读。
	 */
	open(order: readonly number[]): number[] {
		if (this.failed || this.excluded) return [];
		const left = order.filter((at) => !this.verified[at]?.complete);
		const constraint = left.find((at) => this.claims[at]?.mode !== "boost");
		return constraint === undefined ? left : [constraint];
	}

	asks(at: number): Ask[] {
		return [...(this.waiting[at] ?? [])];
	}

	canUnlock(from: number, at: number) {
		return (
			from !== at &&
			this.claims[from]?.mode !== "boost" &&
			!this.failed &&
			!this.excluded &&
			!this.verified[from]?.complete &&
			this.asks(at).some((ask) => !ask.hasDescription)
		);
	}

	dispatch(ask: Ask) {
		this.waiting[ask.at]?.delete(ask);
		this.inFlight++;
	}

	/** 读到头了没有，结果是什么；还有段在读、或还有段该读时为 null。 */
	outcome(order: readonly number[]): Outcome | null {
		if (this.excluded) return "excluded";
		if (this.inFlight > 0) return null;
		if (this.failed) return "failed";
		return this.open(order).length > 0 ? null : "confirmed";
	}
}

type Outcome = "confirmed" | "excluded" | "failed";
type Finished = readonly [Reader, Outcome];
type Entry = SegmentVerdict & { criterion: string; content: string };

type Pass = {
	version: string;
	/** 全体按同一个顺序读条件：要读的段少的在前，一条不符就省下其余的；加分项最后读。 */
	order: readonly number[];
	criteria: readonly string[];
	assessors: readonly Assessor[];
	redactShared: (text: string) => string;
	width: number;
	limit: Gate;
	/** 调用方不要了，或端点不认这次的身份，都从这里停下；排着队的也一起退出。 */
	signal: AbortSignal;
	/** 端点不认这次的身份，再发起也是一样：立刻全部停手。 */
	deny: () => void;
	/** 是调用方不要了：没读完的留给下一次，不算失败。 */
	cancelled: () => boolean;
	/** 一起读到头的人一起报，只算一次进度。 */
	finish: (done: readonly Finished[], rosterChanged?: boolean) => void;
};

function passOf(
	{ people, version }: VerificationPlan,
	caller: AbortSignal | undefined,
	finish: Pass["finish"],
): Pass {
	const stop = new AbortController();
	const claims = people[0]?.claims ?? [];

	const order = claims
		.map(({ mode }, at) => ({
			at,
			boost: Number(mode === "boost"),
			segments: people.reduce(
				(n, p) => n + (p.claims[at]?.pending.length ?? 0),
				0,
			),
		}))
		.sort((a, b) => a.boost - b.boost || a.segments - b.segments)
		.map(({ at }) => at);
	// 有几条条件已经有结论的人也在里面：他照样会与别人合批读其余的条件，登记信息处处都要遮。
	const redactShared = sharedRedactor(
		people.flatMap((p) =>
			p.claims.flatMap((c) => c.pending.map((s) => s.redact)),
		),
	);
	return {
		version,
		order,
		criteria: claims.map((c) => c.criterion),
		assessors: claims.map(({ criterion }) =>
			assessorOf({ version, criterion, redactShared }),
		),
		redactShared,
		width: verificationConcurrency().pass,
		limit: gate(() => verificationConcurrency().pass),
		signal: caller ? AbortSignal.any([caller, stop.signal]) : stop.signal,
		deny: () => stop.abort(new Error("核验端点拒绝了这次的身份")),
		cancelled: () => caller?.aborted === true,
		finish,
	};
}

async function verifyPlan(
	plan: VerificationPlan,
	{ signal, onProgress }: Watch,
	seats: Seats | undefined,
): Promise<VerifyCounts> {
	const { people, settled, window } = plan;
	const cached = settled.confirmed + settled.excluded;
	const progress: VerifyProgress = {
		done: cached,
		total: cached + people.length,
		...settled,
		failed: 0,
	};
	const unfinished = new Set(
		people.map((p) => new Reader(p.personId, p.claims)),
	);
	const pass = passOf(plan, signal, (finished, rosterChanged) => {
		const fresh = finished.filter(([reader]) => unfinished.delete(reader));
		if (!rosterChanged && fresh.length === 0) return;
		for (const [, outcome] of fresh) progress[outcome]++;
		progress.done += fresh.length;
		onProgress?.(
			rosterChanged ? { ...progress, rosterChanged } : { ...progress },
		);
	});
	onProgress?.({ ...progress }, window);
	await (seats
		? rereadEach([...unfinished], pass, seats)
		: readInBatches([...unfinished], pass));
	// 密钥不对时余下的人没有再问，也算没读成。
	if (!pass.cancelled())
		pass.finish([...unfinished].map((reader) => [reader, "failed"]));
	return {
		verified: progress.done - cached - progress.failed,
		cached,
		failed: progress.failed,
	};
}

/**
 * 读一批。keep 把结论留下来并交回最终作数的那一份；没有结论的段记在本人头上。
 * 自己不抛错：调用方不要了，没答完的段原样留着，其余的错都算这几个人没读成。
 */
async function readBatch(
	batch: readonly Ask[],
	pass: Pass,
	keep: (entries: Entry[]) => Promise<SegmentVerdict[]>,
	{
		isolated,
		onSettled,
	}: {
		isolated?: boolean;
		onSettled?: (rosterChanged: boolean) => void;
	} = {},
) {
	const at = batch[0]?.at ?? 0;
	const criterion = pass.criteria[at] ?? "";
	const left = new Set(batch);
	const leave = (asks: readonly Ask[], rosterChanged = false) => {
		for (const ask of asks) if (left.delete(ask)) ask.reader.inFlight--;
		onSettled?.(rosterChanged);
	};
	for (const ask of batch) ask.reader.dispatch(ask);
	try {
		await pass.assessors[at]?.(
			batch,
			async (asks, answers) => {
				const judged = asks.flatMap((ask, i) => {
					const result = judgedOf(answers[i]);
					if (result) return [{ ask, result }];
					if (answers[i] === "denied") pass.deny();
					ask.reader.fail();
					return [];
				});
				const kept = await keep(
					judged.map(({ ask, result }) => ({
						content: ask.content,
						criterion,
						...result,
					})),
				);
				let rosterChanged = false;
				for (const [i, { ask }] of judged.entries()) {
					const result = kept[i];
					if (!result) ask.reader.fail();
					else if (ask.reader.conclude(ask, result)) rosterChanged = true;
				}
				leave(asks, rosterChanged);
			},
			{
				signal: pass.signal,
				limit: pass.limit,
				onDenied: pass.deny,
				isolated,
			},
		);
	} catch {
		if (!pass.cancelled()) for (const ask of left) ask.reader.fail();
	} finally {
		leave([...left]);
	}
}

/** 已落盘的段可以解锁下一条条件，原请求仍占并发位直到流结束。 */
async function readInBatches(readers: readonly Reader[], pass: Pass) {
	const running = new Set<Ask[]>();
	const started = new Set<number>();
	let changed = Promise.withResolvers<void>();
	const keep = (entries: Entry[]) =>
		saveVerdicts(entries, pass.version, { redactShared: pass.redactShared });
	for (;;) {
		while (running.size < pass.width && !pass.signal.aborted) {
			const batch = nextBatch(readers, pass.order, running, started);
			if (!batch?.[0]) break;
			if (!batch[0].hasDescription) started.add(batch[0].at);
			const own = new Set(batch.map((ask) => ask.reader));
			const onSettled = (rosterChanged: boolean) => {
				pass.finish(
					[...own].flatMap((reader): Finished[] => {
						const outcome = reader.outcome(pass.order);
						return outcome ? [[reader, outcome]] : [];
					}),
					rosterChanged,
				);
				if (running.size < pass.width) changed.resolve();
			};
			running.add(batch);
			void readBatch(batch, pass, keep, { onSettled }).finally(() => {
				running.delete(batch);
				changed.resolve();
			});
		}
		if (running.size === 0) return;
		await changed.promise;
		changed = Promise.withResolvers<void>();
	}
}

function nextBatch(
	readers: readonly Reader[],
	order: readonly number[],
	running: ReadonlySet<Ask[]>,
	started: ReadonlySet<number>,
): Ask[] | undefined {
	const ready = readers.flatMap((reader) =>
		reader.open(order).flatMap((at) => reader.asks(at)),
	);
	const byHead = new Map<Ask, Ask[]>();
	for (const [at, asks] of Map.groupBy(ready, (ask) => ask.at)) {
		// 首批立即发出。只在前序请求还会带来同条件的结构化经历时等待合批。
		const moreStructured =
			started.has(at) &&
			[...running].some((batch) =>
				batch.some(
					(ask) => !ask.hasDescription && ask.reader.canUnlock(ask.at, at),
				),
			);
		for (const batch of batchesOf(asks, { moreStructured })) {
			if (batch[0]) byHead.set(batch[0], batch);
		}
	}
	for (const ask of ready) {
		const batch = byHead.get(ask);
		if (batch) return batch;
	}
}

function rereadEach(readers: readonly Reader[], pass: Pass, seats: Seats) {
	return concurrently(readers, pass.width, (reader) =>
		seats
			.run(reader.personId, () => reread(reader, pass), pass.signal)
			.catch((error) => {
				if (!pass.signal.aborted) throw error;
			}),
	);
}

/**
 * 重新核验一个人：结论先攒着，全部读完或已确定不符才一次写入，中途失败时旧结论原样保留。
 * 同一判据下内容相同的经历只问一次：去留按哪份结论算出来，写进去的就是哪份。
 */
async function reread(reader: Reader, pass: Pass) {
	const fresh: Entry[] = [];
	const keep = async (entries: Entry[]) => {
		fresh.push(...entries);
		return entries;
	};
	while (!pass.signal.aborted) {
		const asks = new Map<string, Ask>();
		for (const at of reader.open(pass.order))
			for (const ask of reader.asks(at)) {
				const key = verdictKey(pass.criteria[at] ?? "", ask.content);
				if (!asks.has(key)) asks.set(key, ask);
			}
		if (asks.size === 0) break;
		const byClaim = Map.groupBy(asks.values(), (ask) => ask.at);
		await Promise.all(
			[...byClaim.values()]
				.flatMap((own) => batchesOf(own))
				.map((batch) => readBatch(batch, pass, keep, { isolated: true })),
		);
	}
	if (pass.signal.aborted) return;
	const outcome = reader.outcome(pass.order);
	if (!outcome) return;
	if (outcome !== "failed")
		try {
			await saveVerdicts(fresh, pass.version, { overwrite: true });
		} catch {
			return pass.finish([[reader, "failed"]]);
		}
	pass.finish([[reader, outcome]]);
}
