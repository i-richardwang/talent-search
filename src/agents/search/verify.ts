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
import { maskContactText } from "#/kernel/contact";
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
import { type Assessor, assessorOf, batchesOf, judgedOf } from "./assess";

type Watch = {
	signal?: AbortSignal;
	/** window 只随第一次进度给出。 */
	onProgress?: (progress: VerifyProgress, window?: VerifyWindow) => void;
};

export type Verification = {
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

/** 一个人的一段待读经历。 */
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

	/** 结论答的是「判据加经历内容」：这个人名下问同一件事的条件与段一起定下，不再各问一遍。 */
	conclude(ask: Ask, result: SegmentVerdict) {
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

/** 一次核验里各批共用的东西。 */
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
	finish: (done: readonly Finished[]) => void;
};

function passOf(
	{ people, version }: VerificationPlan,
	caller: AbortSignal | undefined,
	finish: Pass["finish"],
): Pass {
	const stop = new AbortController();
	const claims = people[0]?.claims ?? [];
	const pendingAt = (at: number) =>
		people.flatMap((p) => p.claims[at]?.pending ?? []);
	const order = claims
		.map(({ mode }, at) => ({
			at,
			boost: Number(mode === "boost"),
			segments: pendingAt(at).length,
		}))
		.sort((a, b) => a.boost - b.boost || a.segments - b.segments)
		.map(({ at }) => at);
	// 有几条条件已经有结论的人也在里面：他照样会与别人合批读其余的条件，登记信息处处都要遮。
	const redactors = new Set(
		people.flatMap((p) =>
			p.claims.flatMap((c) => c.pending.map((s) => s.redact)),
		),
	);
	const everyone = new Set([maskContactText, ...redactors]);
	const redactShared = (text: string) =>
		[...everyone].reduce((masked, redact) => redact(masked), text);
	return {
		version,
		order,
		criteria: claims.map((c) => c.criterion),
		assessors: claims.map(({ criterion }) =>
			assessorOf({ version, criterion, redactors }),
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

/** 按核验先后逐批地读；中止后不再发起，已存下的结论照样有效。 */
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
	const pass = passOf(plan, signal, (finished) => {
		const fresh = finished.filter(([reader]) => unfinished.delete(reader));
		if (fresh.length === 0) return;
		for (const [, outcome] of fresh) progress[outcome]++;
		progress.done += fresh.length;
		onProgress?.({ ...progress });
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
	keep: (entries: Entry[], replacing?: string) => Promise<SegmentVerdict[]>,
	{ isolated, onSettled }: { isolated?: boolean; onSettled?: () => void } = {},
) {
	const at = batch[0]?.at ?? 0;
	const criterion = pass.criteria[at] ?? "";
	const left = new Set(batch);
	const leave = (asks: readonly Ask[]) => {
		for (const ask of asks) if (left.delete(ask)) ask.reader.inFlight--;
		onSettled?.();
	};
	for (const ask of batch) ask.reader.dispatch(ask);
	try {
		await pass.assessors[at]?.(
			batch,
			async (asks, answers, { replacing } = {}) => {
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
					replacing,
				);
				for (const [i, { ask, result }] of judged.entries())
					ask.reader.conclude(ask, kept[i] ?? result);
				leave(asks);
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

/**
 * 自动核验：同时在读的批数有上限，空出一个就补下一批，每批读完立刻落盘，不等别的批。
 * 每次都从最靠前的人里该读的那条条件开始，把同一条条件下眼下能读的段凑成一批。
 */
async function readInBatches(readers: readonly Reader[], pass: Pass) {
	const running = new Set<Promise<void>>();
	const keep = async (entries: Entry[], replacing?: string) => {
		let kept = await saveVerdicts(
			replacing !== undefined
				? entries.map((entry) => ({ ...entry, replacing }))
				: entries,
			pass.version,
		);
		const dirtyOf = (rows: readonly SegmentVerdict[]) =>
			entries.flatMap((entry, i) => {
				const reason = rows[i]?.reason ?? "";
				return pass.redactShared(reason) === reason
					? []
					: [{ i, entry: { ...entry, replacing: reason } }];
			});
		for (let round = 0; round < 3; round++) {
			// 另一份不含本次全部人员的核验可能抢先落盘了带己方人名的旧理由：
			// 仅当库里仍是这条不干净旧理由时才条件替换，绝不误盖更新的强制重新核验。
			const dirty = dirtyOf(kept);
			if (dirty.length === 0) return kept;
			const fixed = await saveVerdicts(
				dirty.map(({ entry }) => entry),
				pass.version,
			);
			const next = [...kept];
			for (const [k, { i }] of dirty.entries()) {
				const row = fixed[k];
				if (row) next[i] = row;
			}
			kept = next;
		}
		if (dirtyOf(kept).length === 0) return kept;
		throw new Error("经历核验结论未通过脱敏校验");
	};
	for (;;) {
		while (running.size < pass.width && !pass.signal.aborted) {
			const batch = nextBatch(readers, pass.order);
			if (!batch) break;
			const own = new Set(batch.map((ask) => ask.reader));
			const onSettled = () =>
				pass.finish(
					[...own].flatMap((reader): Finished[] => {
						const outcome = reader.outcome(pass.order);
						return outcome ? [[reader, outcome]] : [];
					}),
				);
			const job = readBatch(batch, pass, keep, { onSettled }).finally(() =>
				running.delete(job),
			);
			running.add(job);
		}
		if (running.size === 0) return;
		await Promise.race(running);
	}
}

function nextBatch(
	readers: readonly Reader[],
	order: readonly number[],
): Ask[] | undefined {
	for (const reader of readers) {
		const head = reader.open(order).flatMap((at) => reader.asks(at))[0];
		if (!head) continue;
		const ready = readers.flatMap((r) =>
			r.open(order).includes(head.at) ? r.asks(head.at) : [],
		);
		return batchesOf(ready).find((batch) => batch.includes(head));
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
