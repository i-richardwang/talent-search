import "@tanstack/react-start/server-only";
import { randomInt } from "node:crypto";
import { z } from "zod";

import { criterionKey } from "#/capabilities/search/verdict";
import { type Gate, singleflight } from "#/kernel/concurrent";
import { cleanContactText, maskContactText } from "#/kernel/contact";
import { internalWordsIn } from "#/kernel/internal-words";
import {
	ASSESS_RUBRIC,
	QUOTE_MAX,
	REASON_MAX,
	type SegmentVerdict,
	snapScore,
} from "#/kernel/search/verification";
import { endpointDenied } from "#/platform/ai/endpoint";
import { profileConfigured, resolveEndpoint } from "#/platform/ai/router";
import {
	IncompleteStream,
	runStructuredStream,
	Unanswered,
} from "#/platform/ai/runtime";
import { assessGate } from "./assess-gate";

export const assessmentElement = z.object({
	n: z.int(),
	reason: z.string(),
	verdict: z.enum(["fit", "borderline", "unfit"]),
	score: z.number().nullable(),
	quote: z.string().nullable(),
});

function clean(text: string) {
	return text &&
		!text.includes("***") &&
		cleanContactText(text) === text.normalize("NFKC")
		? text
		: null;
}

/**
 * 不符的人只能靠理由复核，写长了截断而不丢弃。
 * 经历或判据里单独说到的词是在说候选人的工作，不算带出系统自己的处理细节；
 * 「大模型训练」里的模型不算单独说到，不能拿它放过「模型判定」。
 */
function businessReason(text: string, said: string) {
	const own = new Set(internalWordsIn(said.normalize("NFKC")));
	const leaked = internalWordsIn(text.normalize("NFKC")).some(
		(word) => !own.has(word),
	);
	if (leaked || !clean(text)) return null;
	const letters = Array.from(text);
	return letters.length > REASON_MAX
		? `${letters.slice(0, REASON_MAX - 1).join("")}…`
		: text;
}

export function excerpt(fullText: string, rawQuote?: string | null) {
	const marker = "简历原文：";
	const start = fullText.indexOf(marker);
	if (start < 0 || !rawQuote) return null;
	const original = fullText.slice(start + marker.length).replace(/\s+/g, " ");
	const quote = rawQuote.trim().replace(/\s+/g, " ");
	return quote.length <= QUOTE_MAX && original.includes(quote)
		? clean(quote)
		: null;
}

type Redact = (text: string) => string;

type SegmentAsk = {
	personId: string;
	content: string;
	text: string;
	hasDescription: boolean;
	redact?: Redact;
};

/**
 * 没得出结论的原因：unanswered 是模型答了却不合格，endpoint 是端点出错或超时；
 * denied 是密钥不对、没有权限或还没配置，再问多少次都一样。
 */
type Unjudged = "unanswered" | "endpoint" | "denied";
type GapCause = Unjudged | "interrupted" | "truncated";
type Answer = SegmentVerdict | Unjudged;

export const judgedOf = (answer: Answer | undefined): SegmentVerdict | null =>
	typeof answer === "object" ? answer : null;

/** 怎么占名额、被拒绝时告诉谁。 */
type Dispatch = {
	limit: Gate;
	/** 在让出名额之前就通知：否则排在后面的请求会趁这个空档发出去。 */
	onDenied?: () => void;
};

const unlimited: Gate = (work) => work();

/** redactShared 遮掉这次核验里每一个人的登记信息，凡是会被别人看到的文字都要过一遍。 */
type Question = {
	version: string;
	key: string;
	criterion: string;
	redactShared: Redact;
};

/** 切批前固定全体脱敏器，拆批重问和并发回读也必须遮住同一批身份。 */
export function sharedRedactor(redactors: Iterable<Redact>): Redact {
	const everyone = [...new Set([maskContactText, ...redactors])];
	return (text) => everyone.reduce((masked, redact) => redact(masked), text);
}

/** 跨人合批的段彼此看得见，要遮全体；带原文的段单独一个人读，只遮本人。 */
function textFor(
	{ redactShared }: Question,
	{ text, hasDescription, redact = maskContactText }: SegmentAsk,
) {
	const own = redact(text);
	return hasDescription ? own : redactShared(own);
}

/** 可以留下的理由；空的、带人名联系方式的、说处理过程的都不收。 */
const reasonFor = (
	{ criterion, redactShared }: Question,
	text: string,
	reason: string | null | undefined,
) => businessReason(redactShared(reason?.trim() ?? ""), criterion + text);

function judgment(
	question: Question,
	text: string,
	item: z.infer<typeof assessmentElement>,
): SegmentVerdict | null {
	const reason = reasonFor(question, text, item.reason);
	if (reason === null) return null;
	const { verdict } = item;
	if (verdict === "unfit") return { verdict, score: null, quote: null, reason };
	const score = snapScore(verdict, item.score);
	return score === null
		? null
		: { verdict, score, quote: excerpt(text, item.quote), reason };
}

type Publish = (key: string, answer: Answer) => void;

/** 编号只在这一次请求内作数，跳过一段后靠顺序猜下一个号不会碰巧猜中。 */
async function askModel(
	question: Question,
	segments: ReadonlyMap<string, SegmentAsk>,
	{ limit, onDenied }: Dispatch,
	signal: AbortSignal,
	publish: Publish,
	phase: "initial" | "retry",
): Promise<GapCause> {
	if (!profileConfigured("assess")) return "denied";
	const pending = new Map<number, { key: string; text: string }>();
	const inputs = [...segments].map(([key, segment]) => {
		let n: number;
		do n = randomInt(100, 1000);
		while (pending.has(n) || pending.has(n - 1) || pending.has(n + 1));
		const text = textFor(question, segment);
		pending.set(n, { key, text });
		return { n, text };
	});
	function consume(n: number) {
		const row = pending.get(n);
		if (!row) throw new Unanswered("核验编号重复或未知");
		pending.delete(n);
		return row;
	}
	const ask = async (): Promise<GapCause> => {
		// 放行后才计时。初次请求允许端点重发一次，补缺不再重发。
		const { timeoutMs, maxOutputTokens } = resolveEndpoint("assess");
		const retry = phase === "retry";
		try {
			await runStructuredStream({
				profile: "assess",
				zone: "blind",
				instructions: ASSESS_RUBRIC,
				prompt: JSON.stringify({
					criterion: question.criterion,
					segments: inputs,
				}),
				element: assessmentElement,
				count: inputs.length,
				onInvalid(item) {
					const parsed = assessmentElement.pick({ n: true }).safeParse(item);
					if (!parsed.success) throw new Unanswered("无法识别核验编号");
					consume(parsed.data.n);
				},
				onElement(item) {
					const row = consume(item.n);
					const result = judgment(question, row.text, item);
					if (result) publish(row.key, result);
				},
				abortSignal: AbortSignal.any([
					signal,
					AbortSignal.timeout(retry ? timeoutMs : timeoutMs * 2),
				]),
				limits: retry ? { timeoutMs, maxOutputTokens, retries: 0 } : undefined,
				failure: "经历核验未完成",
			});
		} catch (error) {
			signal.throwIfAborted();
			if (endpointDenied(error)) {
				onDenied?.();
				return "denied";
			}
			if (error instanceof IncompleteStream) {
				return error.reason === "interrupted" ? "interrupted" : "truncated";
			}
			if (!(error instanceof Unanswered)) return "endpoint";
		}
		return "unanswered";
	};
	return limit(() => assessGate(ask, signal), signal);
}

/** 只补一次。传输中断合批续问，输出受限则分段隔离。 */
async function answerBatch(
	question: Question,
	segments: ReadonlyMap<string, SegmentAsk>,
	dispatch: Dispatch,
	signal: AbortSignal,
	publish: Publish,
	needed: (key: string) => boolean,
) {
	const remaining = new Map(segments);
	const accept: Publish = (key, answer) => {
		remaining.delete(key);
		publish(key, answer);
	};
	const missing = await askModel(
		question,
		segments,
		dispatch,
		signal,
		accept,
		"initial",
	);
	signal.throwIfAborted();
	const gaps = [...remaining].filter(([key]) => needed(key));
	if (!gaps.length) return;
	if (missing === "endpoint" || missing === "denied") {
		for (const [key] of gaps) accept(key, missing);
		return;
	}
	const split =
		missing === "truncated" ||
		(missing === "unanswered" && gaps.some(([, s]) => !s.hasDescription));
	const groups = split ? gaps.map((entry) => [entry]) : [gaps];
	await finishAll(
		groups.map(async (group) => {
			const cause = await askModel(
				question,
				new Map(group),
				dispatch,
				signal,
				accept,
				"retry",
			);
			const failed =
				cause === "interrupted" || cause === "truncated" ? "endpoint" : cause;
			for (const [key] of group) if (remaining.has(key)) accept(key, failed);
		}),
	);
}

const SHARED_BATCH_SEGMENTS = 12;
const PERSON_BATCH_SEGMENTS = 6;
const CHUNK_BYTES = 12 * 1024;

/** 按原顺序切块；单段再长也独占一块、不截断，避免长简历的一次请求撞上单请求时限。 */
export function chunksOf<S extends { text: string }>(
	segments: readonly S[],
	size: number,
): S[][] {
	const chunks: S[][] = [];
	let bytes = 0;
	for (const segment of segments) {
		const length = Buffer.byteLength(segment.text);
		const last = chunks.at(-1);
		if (last && last.length < size && bytes + length <= CHUNK_BYTES) {
			last.push(segment);
			bytes += length;
		} else {
			chunks.push([segment]);
			bytes = length;
		}
	}
	return chunks;
}

/** 只有结构化信息的段很短，不同的人合在一次请求里；带简历原文的段一次只读一个人。每一块就是一次请求。 */
export function batchesOf<S extends SegmentAsk>(
	segments: readonly S[],
	{ moreStructured = false } = {},
): S[][] {
	const structured = segments.filter((s) => !s.hasDescription);
	const described = Map.groupBy(
		segments.filter((s) => s.hasDescription),
		(s) => s.personId,
	);
	const shared = chunksOf(structured, SHARED_BATCH_SEGMENTS);
	const tail = shared.at(-1);
	if (moreStructured && tail && tail.length < SHARED_BATCH_SEGMENTS)
		shared.pop();
	return [
		...shared,
		...[...described.values()].flatMap((own) =>
			chunksOf(own, PERSON_BATCH_SEGMENTS),
		),
	];
}

const flights = singleflight<Answer>((answer) => typeof answer === "object");

/** 等全部做完再报错：一件做坏，不丢下另外几件已经做成的。 */
async function finishAll(work: readonly Promise<void>[]) {
	for (const done of await Promise.allSettled(work))
		if (done.status === "rejected") throw done.reason;
}

type Settle<S> = (
	segments: readonly S[],
	answers: readonly Answer[],
) => unknown;

export type Assessor = <S extends SegmentAsk>(
	batch: readonly S[],
	settle: Settle<S>,
	options?: Partial<Dispatch> & {
		signal?: AbortSignal;
		/** 用户要求的重新核验：不接别人在途的结论，也不让别人接到这一次的。 */
		isolated?: boolean;
	},
) => Promise<void>;

/** 同一键的所有引用一起交付。首项就绪即排短写入，写入途中到达的项合并为下一次。 */
function deliveries<S>(settle: Settle<S>, signal: AbortSignal) {
	const ready: { segments: S[]; answer: Answer }[] = [];
	let tail = Promise.resolve();
	async function flush() {
		await new Promise<void>((resolve) => setImmediate(resolve));
		const group = ready.splice(0);
		signal.throwIfAborted();
		await settle(
			group.flatMap((item) => item.segments),
			group.flatMap((item) => item.segments.map(() => item.answer)),
		);
	}
	return (segments: S[], answer: Answer) => {
		ready.push({ segments, answer });
		// 每组只承接上一组的顺序，失败由各自的等待者接收。
		if (ready.length === 1) tail = tail.then(flush, flush);
		return tail;
	};
}

export function assessorOf({
	version,
	criterion,
	redactShared,
}: {
	version: string;
	criterion: string;
	redactShared: Redact;
}): Assessor {
	const question: Question = {
		version,
		key: criterionKey(criterion),
		criterion: redactShared(criterion),
		redactShared,
	};
	return async <S extends SegmentAsk>(
		batch: readonly S[],
		settle: Settle<S>,
		{
			signal = new AbortController().signal,
			limit = unlimited,
			onDenied,
			isolated = false,
		}: Parameters<Assessor>[2] = {},
	) => {
		signal.throwIfAborted();
		const dispatch = { limit, onDenied };
		const deliver = deliveries(settle, signal);
		const pool = isolated ? singleflight<Answer>() : flights;
		const refs = Map.groupBy(batch, (s) =>
			[question.version, question.key, s.content].join("\n"),
		);
		const fresh = new Map<string, S>();
		for (const [key, [segment]] of refs)
			if (segment && !pool.has(key)) fresh.set(key, segment);
		const work: Promise<void>[] = [];
		if (fresh.size)
			work.push(
				pool.launch(
					[...fresh.keys()],
					(stop, publish, needed) =>
						answerBatch(question, fresh, dispatch, stop, publish, needed),
					signal,
				),
			);
		async function receive(key: string, segments: S[]) {
			const answer = await pool.join(key, signal);
			const first = segments[0];
			if (
				!first ||
				fresh.has(key) ||
				typeof answer !== "object" ||
				reasonFor(question, textFor(question, first), answer.reason)
			)
				return deliver(segments, answer);

			// 借用的理由未通过本次脱敏检查，单独补问，修复结果不共享。
			let repaired: Answer = "unanswered";
			await answerBatch(
				question,
				new Map([[key, first]]),
				dispatch,
				signal,
				(_, value) => {
					repaired = value;
				},
				() => true,
			);
			return deliver(segments, repaired);
		}
		for (const [key, segments] of refs) work.push(receive(key, segments));
		await finishAll(work);
	};
}

/** 一次问完一组段，可以来自不同的人；没能得出结论的段返回 null。 */
export async function assessSegments(
	{
		segments,
		...question
	}: { version: string; criterion: string; segments: readonly SegmentAsk[] },
	options: { signal?: AbortSignal; limit?: Gate } = {},
): Promise<(SegmentVerdict | null)[]> {
	const assess = assessorOf({
		...question,
		redactShared: sharedRedactor(segments.flatMap((s) => s.redact ?? [])),
	});
	const out = new Map<SegmentAsk, SegmentVerdict | null>();
	await Promise.all(
		batchesOf(segments).map((batch) =>
			assess(
				batch,
				(settled, answers) => {
					for (const [i, segment] of settled.entries())
						out.set(segment, judgedOf(answers[i]));
				},
				options,
			),
		),
	);
	return segments.map((segment) => out.get(segment) ?? null);
}
