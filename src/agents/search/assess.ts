import "@tanstack/react-start/server-only";
import { z } from "zod";

import { criterionKey } from "#/capabilities/search/verdict";
import { type Gate, singleflight } from "#/kernel/concurrent";
import { cleanContactText, maskContactText } from "#/kernel/contact";
import {
	ASSESS_RUBRIC,
	QUOTE_MAX,
	REASON_MAX,
	type SegmentVerdict,
	snapScore,
} from "#/kernel/search/verification";
import { resolveEndpoint } from "#/platform/ai/router";
import { Rejected, runStructured } from "#/platform/ai/runtime";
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

const PROCESS_TERMS =
	/查询理解|条件表|空表|词表|端点|字段|库里|这一轮|接着说|查词|读成|^模型判定$/;

/** 不符的人只能靠理由复核，写长了截断而不丢弃。 */
function businessReason(text: string) {
	if (PROCESS_TERMS.test(text.normalize("NFKC")) || !safe(text)) return null;
	return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX - 1)}…` : text;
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

type Asked = { label: string; criterion: string };

export type SegmentAsk = {
	personId: string;
	content: string;
	text: string;
	hasDescription: boolean;
	redact?: (text: string) => string;
};

const SCORE_RULE = {
	fit: "判 fit 时 score 须为 75–100 的整数",
	borderline: "判 borderline 时 score 须为 1–74 的整数",
} as const;

const unlimited: Gate = (work) => work();

function assessChunk(
	{ label, criterion }: Asked,
	segments: readonly SegmentAsk[],
	limit: Gate,
	abortSignal: AbortSignal,
): Promise<SegmentVerdict[]> {
	const texts = segments.map(({ text, redact = maskContactText }) =>
		redact(text),
	);
	// 标签与判据由整批共用，其中任何一人的登记信息都不能出现，须依次过每个人的遮蔽。
	const everyone = new Set(
		segments.map(({ redact = maskContactText }) => redact),
	);
	const redactShared = (text: string) =>
		[...everyone].reduce((masked, redact) => redact(masked), text);
	const ask = (deadline: AbortSignal) =>
		runStructured({
			profile: "assess",
			zone: "blind",
			instructions: ASSESS_RUBRIC,
			prompt: JSON.stringify({
				label: redactShared(label),
				criterion: redactShared(criterion),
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
				for (const [i, { redact = maskContactText }] of segments.entries()) {
					const item = byNumber.get(i + 1);
					if (!item) return new Rejected(`缺少编号 ${i + 1}`);
					const { verdict } = item;
					const reason = businessReason(redact(item.reason?.trim() ?? ""));
					if (verdict === "unfit") {
						results.push({ verdict, score: null, quote: null, reason });
						continue;
					}
					const score = snapScore(verdict, item.score);
					if (score === null)
						return new Rejected(`编号 ${i + 1} ${SCORE_RULE[verdict]}`);
					const quote = excerpt(texts[i] ?? "", item.quote);
					results.push({ verdict, score, quote, reason });
				}
				return results;
			},
			attempts: 2,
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

export const SHARED_BATCH_SEGMENTS = 12;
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

type Batch = { segments: SegmentAsk[]; shared: boolean };

/** 只有结构化信息的段很短，不同的人合在一次请求里；带简历原文的段一次只读一个人。 */
function batchesOf(segments: readonly SegmentAsk[]): Batch[] {
	const [described = [], structured = []] = [true, false].map((wanted) =>
		segments.filter((s) => s.hasDescription === wanted),
	);
	const people = Map.groupBy(described, (s) => s.personId);
	return [
		...chunksOf(structured, SHARED_BATCH_SEGMENTS).map((segments) => ({
			segments,
			shared: true,
		})),
		...[...people.values()].flatMap((own) =>
			chunksOf(own, PERSON_BATCH_SEGMENTS).map((segments) => ({
				segments,
				shared: false,
			})),
		),
	];
}

/** 合批失败后逐段各问一次，不让一段拖累同批的其他人；仍没有结论的段为 null。 */
async function assessBatch(
	asked: Asked,
	{ segments, shared }: Batch,
	limit: Gate,
	signal: AbortSignal,
): Promise<(SegmentVerdict | null)[]> {
	const attempt = (chunk: readonly SegmentAsk[]) =>
		assessChunk(asked, chunk, limit, signal).catch(() => {
			signal.throwIfAborted();
			return null;
		});
	const together = await attempt(segments);
	if (together) return together;
	if (!shared || segments.length === 1) return segments.map(() => null);
	const alone = await Promise.all(
		segments.map((segment) => attempt([segment])),
	);
	return alone.map((answer) => answer?.[0] ?? null);
}

const flights = singleflight<SegmentVerdict | null>();

/**
 * 按同一判据核验一组经历段，可以来自不同的人；没能得出结论的段返回 null。
 * 同一版本、同一判据下内容相同的段，进程内只在途核验一次：多个页签、多位用户或助手与搜索页
 * 同时要同一段时共用结论。键与落盘缓存一致，共用的范围也与缓存一致。
 */
export function assessSegments(
	{
		version,
		segments,
		...asked
	}: Asked & { version: string; segments: readonly SegmentAsk[] },
	{ signal, limit = unlimited }: { signal?: AbortSignal; limit?: Gate } = {},
): Promise<(SegmentVerdict | null)[]> {
	if (signal?.aborted) return Promise.reject(signal.reason);
	const keyOf = ({ content }: SegmentAsk) =>
		[version, criterionKey(asked.criterion), content].join("\n");
	const fresh = new Map<string, SegmentAsk>();
	for (const segment of segments) {
		const key = keyOf(segment);
		if (!flights.has(key)) fresh.set(key, segment);
	}
	for (const batch of batchesOf([...fresh.values()]))
		flights.launch(batch.segments.map(keyOf), (stopped) =>
			assessBatch(asked, batch, limit, stopped),
		);
	return Promise.all(
		segments.map((segment) => flights.join(keyOf(segment), signal)),
	);
}
