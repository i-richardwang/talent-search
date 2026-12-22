import "@tanstack/react-start/server-only";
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
	scoreRule,
	snapScore,
} from "#/kernel/search/verification";
import { endpointDenied } from "#/platform/ai/endpoint";
import { profileConfigured, resolveEndpoint } from "#/platform/ai/router";
import { Rejected, runStructured, Unanswered } from "#/platform/ai/runtime";
import { assessGate } from "./assess-gate";

const input = z.object({
	items: z.array(
		z.object({
			n: z.int(),
			reason: z.string().nullish(),
			verdict: z.enum(["fit", "borderline", "unfit"]),
			score: z.number().nullish(),
			quote: z.string().nullish(),
		}),
	),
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

export type SegmentAsk = {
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
export type Answer = SegmentVerdict | Unjudged;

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

/**
 * 遮蔽在切块、去重与逐段重问之前就定下来：同一次核验里谁都可能与谁合批，
 * 只按当时那一批人遮，拆开重问时就会带出不在这一批里的人。
 */
function questionOf(
	version: string,
	criterion: string,
	redactors: Iterable<Redact>,
): Question {
	const everyone = new Set([maskContactText, ...redactors]);
	const redactShared = (text: string) =>
		[...everyone].reduce((masked, redact) => redact(masked), text);
	return {
		version,
		key: criterionKey(criterion),
		criterion: redactShared(criterion),
		redactShared,
	};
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

function askModel(
	question: Question,
	segments: readonly SegmentAsk[],
	attempts: number,
	{ limit, onDenied }: Dispatch,
	abortSignal: AbortSignal,
): Promise<SegmentVerdict[]> {
	const { criterion, redactShared } = question;
	const texts = segments.map((segment) => textFor(question, segment));
	const ask = (deadline: AbortSignal) =>
		runStructured({
			profile: "assess",
			zone: "blind",
			instructions: ASSESS_RUBRIC,
			prompt: JSON.stringify({
				criterion,
				segments: texts.map((text, i) => ({ n: i + 1, text })),
			}),
			tool: {
				name: "assess",
				description: "逐段提交理由、符合程度与摘录",
				input,
			},
			accept: ({ items }) => {
				const byNumber = new Map(items.map((item) => [item.n, item]));
				if (items.length !== texts.length || byNumber.size !== texts.length)
					return new Rejected("每个编号必须恰好出现一次");
				const results: SegmentVerdict[] = [];
				for (const [i, text] of texts.entries()) {
					const item = byNumber.get(i + 1);
					if (!item) return new Rejected(`缺少编号 ${i + 1}`);
					const { verdict } = item;
					const reason = reasonFor(question, text, item.reason);
					if (reason === null)
						return new Rejected(
							`编号 ${i + 1} 的 reason 须写一句业务理由，不能为空，也不能带人名、工号、联系方式或处理过程`,
						);
					if (verdict === "unfit") {
						results.push({ verdict, score: null, quote: null, reason });
						continue;
					}
					const score = snapScore(verdict, item.score);
					if (score === null)
						return new Rejected(
							`编号 ${i + 1} 判 ${verdict} 时 score 须取 ${scoreRule(verdict)}`,
						);
					results.push({
						verdict,
						score,
						quote: excerpt(text, item.quote),
						reason,
					});
				}
				return results;
			},
			attempts,
			redact: redactShared,
			abortSignal: AbortSignal.any([abortSignal, deadline]),
			failure: "经历核验未完成",
		});
	// 排队等名额不计时：放行后才开始算，否则名额紧时排在后面的人没问就先超时。
	return limit(
		() =>
			assessGate(
				() =>
					ask(
						AbortSignal.timeout(resolveEndpoint("assess").timeoutMs * 2),
					).catch((error) => {
						if (endpointDenied(error)) onDenied?.();
						throw error;
					}),
				abortSignal,
			),
		abortSignal,
	);
}

async function answersOf(
	question: Question,
	segments: readonly SegmentAsk[],
	attempts: number,
	dispatch: Dispatch,
	signal: AbortSignal,
): Promise<Answer[]> {
	if (!profileConfigured("assess")) return segments.map(() => "denied");
	try {
		return await askModel(question, segments, attempts, dispatch, signal);
	} catch (error) {
		signal.throwIfAborted();
		const why: Unjudged =
			error instanceof Unanswered
				? "unanswered"
				: endpointDenied(error)
					? "denied"
					: "endpoint";
		return segments.map(() => why);
	}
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
export function batchesOf<S extends SegmentAsk>(segments: readonly S[]): S[][] {
	const structured = segments.filter((s) => !s.hasDescription);
	const described = Map.groupBy(
		segments.filter((s) => s.hasDescription),
		(s) => s.personId,
	);
	return [
		...chunksOf(structured, SHARED_BATCH_SEGMENTS),
		...[...described.values()].flatMap((own) =>
			chunksOf(own, PERSON_BATCH_SEGMENTS),
		),
	];
}

const flights = singleflight<Answer>();

/** 会一起出结果的一组段。borrowed 是接上别人在途的那次请求；replacing 是被拒的借来旧理由，供落盘时条件替换。 */
type Group<S> = {
	segments: readonly S[];
	answers: Promise<readonly Answer[]>;
	borrowed?: boolean;
	replacing?: string;
};

/**
 * 问一次。同一版本、同一判据下内容相同的段，进程内只在途核验一次，键与落盘缓存一致。
 * 接上别人在途的与自己新发的各成一组：谁先读完谁先落盘，别人那次卡住不拖累自己的。
 */
function askShared<S extends SegmentAsk>(
	question: Question,
	segments: readonly S[],
	attempts: number,
	dispatch: Dispatch,
	signal?: AbortSignal,
): Group<S>[] {
	signal?.throwIfAborted();
	const keyOf = ({ content }: SegmentAsk) =>
		[question.version, question.key, content].join("\n");
	const groups = Map.groupBy(segments, (s) => flights.workOf(keyOf(s)));
	const own = groups.get(undefined) ?? [];
	const fresh = new Map(own.map((segment) => [keyOf(segment), segment]));
	if (fresh.size > 0)
		flights.launch([...fresh.keys()], (stopped) =>
			answersOf(question, [...fresh.values()], attempts, dispatch, stopped),
		);
	return [...groups].map(([work, group]) => ({
		segments: group,
		answers: Promise.all(group.map((s) => flights.join(keyOf(s), signal))),
		borrowed: work !== undefined,
	}));
}

/** 等全部做完再报错：一件做坏，不丢下另外几件已经做成的。 */
async function finishAll(work: readonly Promise<void>[]) {
	for (const done of await Promise.allSettled(work))
		if (done.status === "rejected") throw done.reason;
}

export type Assessor = <S extends SegmentAsk>(
	batch: readonly S[],
	/** 有了结论就交出，不等同批的其余段；接上别人在途的、逐段重问的，各自分开交。replacing 给出被拒的借来旧理由，仅当库里仍是该旧值时条件替换。 */
	settle: (
		segments: readonly S[],
		answers: readonly Answer[],
		options?: { replacing?: string },
	) => unknown,
	options?: Partial<Dispatch> & {
		signal?: AbortSignal;
		/** 用户要求的重新核验：不接别人在途的结论，也不让别人接到这一次的。 */
		isolated?: boolean;
	},
) => Promise<void>;

/**
 * 按同一判据核验一批又一批经历段。redactors 是这次核验里全部人员的遮蔽函数，读过没读过的都算；
 * 之后每次给一批（batchesOf 切出的一块），跨人合批没能作答时才逐段各问一次，不让一段拖累同批的其他人。
 * 端点出错时拆开重问只会成倍加压，直接交回。
 */
export function assessorOf({
	version,
	criterion,
	redactors,
}: {
	version: string;
	criterion: string;
	redactors: Iterable<Redact>;
}): Assessor {
	const question = questionOf(version, criterion, redactors);
	return async <S extends SegmentAsk>(
		batch: readonly S[],
		settle: (
			segments: readonly S[],
			answers: readonly Answer[],
			options?: { replacing?: string },
		) => unknown,
		{
			signal,
			limit = unlimited,
			onDenied,
			isolated = false,
		}: Parameters<Assessor>[2] = {},
	) => {
		signal?.throwIfAborted();
		const dispatch = { limit, onDenied };
		const askAlone = (
			own: readonly S[],
			attempts: number,
			replacing?: string,
		): Group<S>[] => [
			{
				segments: own,
				answers: answersOf(
					question,
					own,
					attempts,
					dispatch,
					signal ?? new AbortController().signal,
				),
				replacing,
			},
		];
		const ask = isolated
			? askAlone
			: (own: readonly S[], attempts: number) =>
					askShared(question, own, attempts, dispatch, signal);
		// 别人那次只遮了他自己那批人：理由里写着这一次的人就不能接，自己另问。
		const safe = (segment: S, { reason }: SegmentVerdict) =>
			reasonFor(question, textFor(question, segment), reason) !== null;
		const shared = batch.length > 1 && batch.some((s) => !s.hasDescription);
		const deliver = async (group: Group<S>, splits: boolean) => {
			const answers = await group.answers;
			const settled: S[] = [];
			const given: Answer[] = [];
			const again: (() => Group<S>[])[] = [];
			for (const [i, segment] of group.segments.entries()) {
				const answer = answers[i] ?? "unanswered";
				if (splits && answer === "unanswered")
					again.push(() => ask([segment], 1));
				else if (
					group.borrowed &&
					typeof answer === "object" &&
					!safe(segment, answer)
				)
					again.push(() => askAlone([segment], 2, answer.reason ?? undefined));
				else {
					settled.push(segment);
					given.push(answer);
				}
			}
			if (settled.length > 0)
				await settle(
					settled,
					given,
					group.replacing !== undefined
						? { replacing: group.replacing }
						: undefined,
				);
			await finishAll(
				again.flatMap((retry) => retry().map((one) => deliver(one, false))),
			);
		};
		await finishAll(ask(batch, 2).map((group) => deliver(group, shared)));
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
		redactors: segments.map(({ redact = maskContactText }) => redact),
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
