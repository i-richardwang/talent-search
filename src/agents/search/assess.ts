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

function safe(text: string) {
	return text &&
		!text.includes("***") &&
		cleanContactText(text) === text.normalize("NFKC")
		? text
		: null;
}

/**
 * 不符的人只能靠理由复核，写长了截断而不丢弃。
 * 经历或判据里本来就有的词是在说候选人的工作，不算带出系统自己的处理细节。
 */
function businessReason(text: string, said: string) {
	const leaked = internalWordsIn(text.normalize("NFKC")).some(
		(word) => !said.includes(word),
	);
	if (leaked || !safe(text)) return null;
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
		? safe(quote)
		: null;
}

export type SegmentAsk = {
	personId: string;
	content: string;
	text: string;
	hasDescription: boolean;
	redact?: (text: string) => string;
};

/**
 * 没得出结论的原因：unanswered 是模型答了却不合格，endpoint 是端点出错或超时；
 * denied 是密钥不对、没有权限或还没配置，再问多少次都一样。
 */
type Unjudged = "unanswered" | "endpoint" | "denied";
export type Answer = SegmentVerdict | Unjudged;

export const judgedOf = (answer: Answer | undefined): SegmentVerdict | null =>
	typeof answer === "object" ? answer : null;

const unlimited: Gate = (work) => work();

/** 整批共用的文字：判据与模型写回的理由，任何一位成员的登记信息都不能出现在里面。 */
type Question = {
	version: string;
	key: string;
	criterion: string;
	redactShared: (text: string) => string;
};

/**
 * 遮蔽在切块、去重与逐段重问之前就定下来：同一次核验里谁都可能与谁合批，
 * 只按当时那一批人遮，拆开重问时就会带出不在这一批里的人。
 */
function questionOf(
	version: string,
	criterion: string,
	segments: readonly SegmentAsk[],
): Question {
	const everyone = new Set(
		segments.map(({ redact = maskContactText }) => redact),
	);
	const redactShared = (text: string) =>
		[...everyone].reduce((masked, redact) => redact(masked), text);
	return {
		version,
		key: criterionKey(criterion),
		criterion: redactShared(criterion),
		redactShared,
	};
}

function askModel(
	{ criterion, redactShared }: Question,
	segments: readonly SegmentAsk[],
	attempts: number,
	limit: Gate,
	abortSignal: AbortSignal,
): Promise<SegmentVerdict[]> {
	const texts = segments.map(({ text, redact = maskContactText }) =>
		redact(text),
	);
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
					const reason = businessReason(
						redactShared(item.reason?.trim() ?? ""),
						criterion + text,
					);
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
			abortSignal: AbortSignal.any([abortSignal, deadline]),
			failure: "经历核验未完成",
		});
	// 排队等名额不计时：放行后才开始算，否则名额紧时排在后面的人没问就先超时。
	return limit(
		() =>
			assessGate(
				() => ask(AbortSignal.timeout(resolveEndpoint("assess").timeoutMs * 2)),
				abortSignal,
			),
		abortSignal,
	);
}

async function answersOf(
	question: Question,
	segments: readonly SegmentAsk[],
	attempts: number,
	limit: Gate,
	signal: AbortSignal,
): Promise<Answer[]> {
	if (!profileConfigured("assess")) return segments.map(() => "denied");
	try {
		return await askModel(question, segments, attempts, limit, signal);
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

/** 问一次。同一版本、同一判据下内容相同的段，进程内只在途核验一次，键与落盘缓存一致。 */
function askShared(
	question: Question,
	segments: readonly SegmentAsk[],
	attempts: number,
	limit: Gate,
	signal?: AbortSignal,
): Promise<Answer[]> {
	const keyOf = ({ content }: SegmentAsk) =>
		[question.version, question.key, content].join("\n");
	const fresh = new Map<string, SegmentAsk>();
	for (const segment of segments) {
		const key = keyOf(segment);
		if (!flights.has(key)) fresh.set(key, segment);
	}
	if (fresh.size > 0)
		flights.launch([...fresh.keys()], (stopped) =>
			answersOf(question, [...fresh.values()], attempts, limit, stopped),
		);
	return Promise.all(
		segments.map((segment) => flights.join(keyOf(segment), signal)),
	);
}

export type Assessor = <S extends SegmentAsk>(
	batch: readonly S[],
	/** 有了结论就交出，不等同批的其余段；逐段重问时每段各交一次。 */
	settle: (segments: readonly S[], answers: readonly Answer[]) => unknown,
	options?: {
		signal?: AbortSignal;
		limit?: Gate;
		/** 用户要求的重新核验：不接别人在途的结论，也不让别人接到这一次的。 */
		isolated?: boolean;
	},
) => Promise<void>;

/**
 * 按同一判据核验一批又一批经历段。segments 是这次可能读到的全部段，遮蔽按它们一次定好；
 * 之后每次给一批（batchesOf 切出的一块），跨人合批没能作答时才逐段各问一次，不让一段拖累同批的其他人。
 * 端点出错时拆开重问只会成倍加压，直接交回。
 */
export function assessorOf({
	version,
	criterion,
	segments,
}: {
	version: string;
	criterion: string;
	segments: readonly SegmentAsk[];
}): Assessor {
	const question = questionOf(version, criterion, segments);
	return async (
		batch,
		settle,
		{ signal, limit = unlimited, isolated = false } = {},
	) => {
		signal?.throwIfAborted();
		const ask = (own: typeof batch, attempts: number) =>
			isolated
				? answersOf(
						question,
						own,
						attempts,
						limit,
						signal ?? new AbortController().signal,
					)
				: askShared(question, own, attempts, limit, signal);
		const answers = await ask(batch, 2);
		const shared = batch.length > 1 && batch.some((s) => !s.hasDescription);
		const again = new Set(
			shared ? batch.filter((_, i) => answers[i] === "unanswered") : [],
		);
		const settled = [...batch.entries()].filter(([, s]) => !again.has(s));
		if (settled.length > 0)
			await settle(
				settled.map(([, s]) => s),
				settled.map(([i]) => answers[i] as Answer),
			);
		const alone = await Promise.allSettled(
			[...again].map(async (segment) =>
				settle([segment], await ask([segment], 1)),
			),
		);
		for (const one of alone) if (one.status === "rejected") throw one.reason;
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
	const assess = assessorOf({ ...question, segments });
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
