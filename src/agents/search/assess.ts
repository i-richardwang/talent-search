import "@tanstack/react-start/server-only";
import { z } from "zod";

import { criterionKey } from "#/capabilities/search/verdict";
import { singleflight } from "#/kernel/concurrent";
import { cleanContactText, maskContactText } from "#/kernel/contact";
import {
	ASSESS_RUBRIC,
	type SegmentVerdict,
} from "#/kernel/search/verification";
import { resolveEndpoint } from "#/platform/ai/router";
import { Rejected, runStructured } from "#/platform/ai/runtime";
import { assessGate } from "./assess-gate";

const input = z.object({
	items: z.array(
		z.object({
			n: z.int(),
			verdict: z.enum(["fit", "borderline", "unfit"]),
			score: z.number().nullish(),
			quote: z.string().nullish(),
			reason: z.string().nullish(),
		}),
	),
});

function safe(text: string, limit: number) {
	return text &&
		text.length <= limit &&
		!text.includes("***") &&
		cleanContactText(text) === text.normalize("NFKC")
		? text
		: null;
}

const PROCESS_TERMS =
	/查询理解|条件表|空表|词表|端点|字段|库里|这一轮|接着说|查词|读成|^模型判定$/;

function businessReason(text: string) {
	return PROCESS_TERMS.test(text.normalize("NFKC")) ? null : safe(text, 80);
}

export function excerpt(fullText: string, rawQuote?: string | null) {
	const marker = "简历原文：";
	const start = fullText.indexOf(marker);
	if (start < 0 || !rawQuote) return null;
	const original = fullText.slice(start + marker.length).replace(/\s+/g, " ");
	const quote = rawQuote.trim().replace(/\s+/g, " ");
	return original.includes(quote) ? safe(quote, 120) : null;
}

type Asked = {
	label: string;
	criterion: string;
	redact?: (text: string) => string;
};

function assessChunk(
	{ label, criterion, redact = maskContactText }: Asked,
	segments: readonly string[],
	abortSignal: AbortSignal,
): Promise<SegmentVerdict[]> {
	const texts = segments.map(redact);
	const ask = (deadline: AbortSignal) =>
		runStructured({
			profile: "assess",
			zone: "blind",
			instructions: ASSESS_RUBRIC,
			prompt: JSON.stringify({
				label: redact(label),
				criterion: redact(criterion),
				segments: texts.map((text, i) => ({ n: i + 1, text })),
			}),
			tool: {
				name: "assess",
				description: "逐段提交符合程度、摘录与理由",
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
					const { verdict, score } = item;
					const reason = businessReason(redact(item.reason?.trim() ?? ""));
					if (verdict === "unfit")
						results.push({ verdict, score: null, quote: null, reason });
					else {
						if (!score || !Number.isInteger(score) || score < 1 || score > 100)
							return new Rejected(`编号 ${i + 1} 必须给出 1–100 整数分`);
						results.push({
							verdict,
							score,
							quote: excerpt(text, item.quote),
							reason,
						});
					}
				}
				return results;
			},
			attempts: 2,
			abortSignal: AbortSignal.any([abortSignal, deadline]),
			failure: "经历核验未完成",
		});
	// 排队等名额不计时：放行后才开始算，否则名额紧时排在后面的人没问就先超时。
	return assessGate(
		() => ask(AbortSignal.timeout(resolveEndpoint("assess").timeoutMs * 2)),
		abortSignal,
	);
}

const CHUNK_SEGMENTS = 6;
const CHUNK_BYTES = 12 * 1024;

/** 按原顺序切块；单段再长也独占一块、不截断，避免长简历的一次请求撞上单请求时限。 */
export function chunksOf<S extends { text: string }>(
	segments: readonly S[],
): S[][] {
	const chunks: S[][] = [];
	let bytes = 0;
	for (const segment of segments) {
		const size = Buffer.byteLength(segment.text);
		const last = chunks.at(-1);
		if (last && last.length < CHUNK_SEGMENTS && bytes + size <= CHUNK_BYTES) {
			last.push(segment);
			bytes += size;
		} else {
			chunks.push([segment]);
			bytes = size;
		}
	}
	return chunks;
}

const flights = singleflight<SegmentVerdict>();

/**
 * 同一版本、同一判据下内容相同的段，进程内只在途核验一次：多个页签、多位用户或助手与搜索页
 * 同时要同一段时共用结论。键与落盘缓存一致，共用的范围也与缓存一致。
 */
export function assessPersonCondition(
	{
		version,
		segments,
		...asked
	}: Asked & {
		version: string;
		segments: readonly { content: string; text: string }[];
	},
	abortSignal?: AbortSignal,
): Promise<SegmentVerdict[]> {
	if (abortSignal?.aborted) return Promise.reject(abortSignal.reason);
	const keyOf = (content: string) =>
		[version, criterionKey(asked.criterion), content].join("\n");
	const fresh = new Map<string, { content: string; text: string }>();
	for (const segment of segments) {
		const key = keyOf(segment.content);
		if (!flights.has(key)) fresh.set(key, segment);
	}
	for (const chunk of chunksOf([...fresh.values()]))
		flights.launch(
			chunk.map((segment) => keyOf(segment.content)),
			(signal) =>
				assessChunk(
					asked,
					chunk.map((segment) => segment.text),
					signal,
				),
		);
	return Promise.all(
		segments.map((segment) =>
			flights.join(keyOf(segment.content), abortSignal),
		),
	);
}
