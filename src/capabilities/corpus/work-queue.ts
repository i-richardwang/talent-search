import "@tanstack/react-start/server-only";
import { z } from "zod";
import { recordPeople } from "#/platform/audit/audit";
import { pool } from "#/platform/db";
import { withReadSnapshot } from "#/platform/db/snapshot";
import { deriveAnswer, pendingInputs, saveResults } from "./derive-requests";
import type { DeriveKind } from "./derive-standard";
import {
	agentJudge,
	modelJudge,
	openWords,
	type Question,
	type Submission,
	submitJudgment,
	submitPlacement,
} from "./judgment";
import type { Report } from "./report";
import { GUIDE, guideIdentity } from "./review-guide";
import { PLACEMENT_SCHEMA } from "./vocabulary-rules";

/**
 * 语料待办队列：经历解析（derive）与词表判定（review）的领取与交卷协议。
 * 外部处理方经 MCP / HTTP 投影使用，内置处理器在进程内直接调用同一组函数；
 * 只有外部读取写 derive-read 审计，内置处理器交卷时附上模型名以复用回答缓存。
 */

export type CorpusQueueKind = DeriveKind | "review";

/** 内置处理器：领一批、答一批，直到队列取空或超过截止时刻。由智能体层提供，任务层注入。 */
export type CorpusSolver = (
	kind: CorpusQueueKind,
	report: Report,
	deadline?: number,
) => Promise<void>;

const MAX_DERIVE_BATCH = 100;
export const DERIVE_BODY_BYTES = 512 * 1024;
export const REVIEW_BODY_BYTES = 64 * 1024;
const REVIEW_LIMIT_MAX = 100;
export const REVIEW_LIMIT_DEFAULT = 20;

const deriveKind = z.enum(["extract", "align"]);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

export const deriveClaim = z
	.object({
		kind: deriveKind,
		limit: z.coerce.number().int().min(1).max(MAX_DERIVE_BATCH).default(20),
		part: z.coerce.number().int().nonnegative().default(0),
		parts: z.coerce.number().int().min(1).max(1024).default(1),
	})
	.refine((v) => v.part < v.parts);

export type DeriveClaim = z.output<typeof deriveClaim>;

function deriveSubmission<T extends z.ZodType>(answer: T) {
	return z.object({
		kind: deriveKind,
		standard: sha256,
		results: z.array(answer).min(1).max(MAX_DERIVE_BATCH),
	});
}

/** 单条结果格式错误时按项回执 invalid，不整批拒收。 */
export const deriveEnvelope = deriveSubmission(z.unknown());
export type DeriveEnvelope = z.output<typeof deriveEnvelope>;

export const reviewClaim = z.object({
	limit: z.int().min(1).max(REVIEW_LIMIT_MAX).optional(),
});

export const reviewSubmission = z.object({
	id: z.int32().positive(),
	guideIdentity: sha256,
	judge: z.string(),
	judgment: PLACEMENT_SCHEMA,
});

/** 外部协议的工具名、说明与入参；内置处理器沿用其中的逐项结果格式。 */
export const CORPUS_TOOLS = {
	derive_list: {
		description:
			"取一批待抽取能力（extract）或对齐序列（align）的外部经历。按返回的 instructions 与 schema 作答。inputs 为空表示当前这一类没有待办。多个处理方可约定同一 parts，各取不同的 part（从 0 开始）。",
		input: deriveClaim,
	},
	derive_submit: {
		description:
			"交回同一批的 kind、standard 和逐项结果，result 使用取任务时给出的回答格式。只有已尝试且确实无法处理的项才交 unable。逐项检查回执，invalid 可修正，expired 需重新取题，conflict 表示已有另一份结果。",
		input: deriveSubmission(deriveAnswer(z.record(z.string(), z.unknown()))),
	},
	review_list: {
		description:
			"取一批待判词及其人数、参考词和当批指南 guide。逐词按指南作答。words 为空表示当前没有待判词。",
		input: reviewClaim,
	},
	review_submit: {
		description:
			"交回一个词的判定。照抄取题时的 id 和 guideIdentity，judge 填判定方的短标识，judgment 按 guide 作答。收到 accepted 后由整理任务应用。invalid 可修正，taken 表示已有判定，missing 表示题目已失效。",
		input: reviewSubmission,
	},
} as const;

export type CorpusTool = keyof typeof CORPUS_TOOLS;

type Delivery = {
	/** 内置处理器的模型名：交卷时据此复用回答缓存并记录判定方。 */
	model?: string;
	/** 有新答案入库后立即安排下一轮应用；失败只记日志，不影响已接收的回执。 */
	onAccepted?: () => Promise<unknown>;
};

async function afterAccepted(onAccepted: Delivery["onAccepted"]) {
	if (!onAccepted) return;
	try {
		await onAccepted();
	} catch (error) {
		console.error("结果已保存，未能安排下一轮处理", error);
	}
}

export async function claimDeriveBatch(
	claim: DeriveClaim,
	reader: "builtin" | "external",
) {
	const { personIds, ...batch } = await withReadSnapshot("all", (client) =>
		pendingInputs(client, claim),
	);
	if (reader === "external")
		await recordPeople(pool, { action: "derive-read", personIds });
	return batch;
}

export type DeriveBatch = Awaited<ReturnType<typeof claimDeriveBatch>>;

export async function submitDeriveBatch(
	{ kind, standard, results }: DeriveEnvelope,
	{ model, onAccepted }: Delivery = {},
) {
	const { receipts, added } = await saveResults(kind, standard, results, model);
	if (added) await afterAccepted(onAccepted);
	return { results: receipts };
}

export type DeriveReceipts = Awaited<ReturnType<typeof submitDeriveBatch>>;

export function reviewLimitOf(url: string): number {
	const raw = Number(new URL(url).searchParams.get("limit"));
	if (!Number.isInteger(raw) || raw <= 0) return REVIEW_LIMIT_DEFAULT;
	return Math.min(raw, REVIEW_LIMIT_MAX);
}

type PendingWord = Question & {
	id: number;
	guideIdentity: string;
	collectedAt: string;
};

export type ReviewBatch = {
	words: PendingWord[];
	guide: { identity: string; text: string };
};

export async function claimReviewBatch(
	limit = REVIEW_LIMIT_DEFAULT,
	skipped?: readonly number[],
): Promise<ReviewBatch> {
	const identity = guideIdentity();
	const rows = await openWords(pool, identity, limit, skipped && [...skipped]);
	return {
		words: rows.map((one) => ({
			collectedAt: one.collectedAt.toISOString(),
			guideIdentity: one.guideIdentity,
			id: one.id,
			near: one.near,
			people: one.people,
			word: one.word,
		})),
		guide: { identity, text: GUIDE },
	};
}

export type ReviewOutcome =
	| { ok: true; submission: Submission | "invalid" }
	| { ok: false; why: string };

/**
 * 交回一个词的判定。structure 只校验结构后入队（HTTP 接口，领域规则留待整理任务应用时执行）；
 * placement 当场按当前词与参考词核对领域规则（MCP 与内置处理器）。
 */
export async function submitReviewItem(
	body: unknown,
	check: "structure" | "placement",
	{ model, onAccepted }: Delivery = {},
): Promise<ReviewOutcome> {
	if (typeof body !== "object" || body === null)
		return { ok: false, why: "这份判定不是 JSON" };
	const {
		guideIdentity: identity,
		id,
		judge,
		judgment,
	} = body as Record<string, unknown>;
	if (!Number.isInteger(id)) return { ok: false, why: "缺 id" };
	if (typeof identity !== "string" || !/^[a-f0-9]{64}$/.test(identity))
		return { ok: false, why: "缺 guideIdentity" };
	const name = model ? modelJudge(model) : agentJudge(judge);
	if (!name)
		return {
			ok: false,
			why: "judge 要是 1 到 40 个字母、数字、-、_ 或 .",
		};
	if (
		typeof judgment !== "object" ||
		judgment === null ||
		Array.isArray(judgment)
	)
		return { ok: false, why: "judgment 不是对象" };
	if (identity !== guideIdentity()) return { ok: true, submission: "missing" };
	const write = check === "placement" ? submitPlacement : submitJudgment;
	const submission = await write(pool, id as number, identity, name, judgment);
	if (submission === "accepted") await afterAccepted(onAccepted);
	return { ok: true, submission };
}

export function reviewReceipt(result: ReviewOutcome) {
	if (!result.ok) return { status: "invalid" as const, error: result.why };
	switch (result.submission) {
		case "accepted":
			return { accepted: true as const };
		case "invalid":
			return {
				status: result.submission,
				error: "判定不符合当前词和参考词的指南",
			};
		case "missing":
			return {
				status: result.submission,
				error: "这个词不在队列里，或者判定标准已经更新",
			};
		case "taken":
			return { status: result.submission, error: "这个词已经有人判过了" };
	}
}

export type ReviewReceipt = ReturnType<typeof reviewReceipt>;
