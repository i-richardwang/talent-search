import "@tanstack/react-start/server-only";
import {
	agentJudge,
	type Judge,
	modelJudge,
	openWords,
	type Question,
	type Submission,
	submitJudgment,
	submitPlacement,
} from "#/corpus/judgment";
import { GUIDE, guideIdentity } from "#/corpus/review-guide";

import { pool } from "#/db";
import { reviewConfigured as chatReviewConfigured } from "./chat";
import { readBody } from "./request-body";

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

export const REVIEW_BODY_BYTES = 64 * 1024;

function token(): string {
	return process.env.REVIEW_TOKEN?.trim() ?? "";
}

export function reviewJudge(): Judge {
	const value = process.env.REVIEW_JUDGE?.trim();
	if (!value) return chatReviewConfigured() ? "model" : "off";
	if (value !== "model" && value !== "external" && value !== "off")
		throw new Error(
			`REVIEW_JUDGE=${value} 无效，只能是 model、external 或 off`,
		);
	if (value === "model" && !chatReviewConfigured())
		throw new Error(
			"REVIEW_JUDGE=model 需要 EXTRACT_BASE_URL 与 REVIEW_MODEL 或 EXTRACT_MODEL",
		);
	return value;
}

/** 要求 REVIEW_TOKEN 独立于 DERIVE_TOKEN，未开放时返回 404 以区别于 401。 */
export function configured(): boolean {
	const secret = token();
	return (
		reviewJudge() === "external" &&
		secret.length > 0 &&
		secret !== process.env.DERIVE_TOKEN?.trim()
	);
}

export function authorized(request: Request): boolean {
	const header = request.headers.get("authorization") ?? "";
	const expected = `Bearer ${token()}`;
	return configured() && header === expected;
}

export function rejectReview(request: Request) {
	if (!configured())
		return Response.json({ error: "not found" }, { status: 404 });
	if (!authorized(request))
		return Response.json({ error: "unauthorized" }, { status: 401 });
}

type PendingView = Question & {
	id: number;
	guideIdentity: string;
	collectedAt: string;
};

export async function pending(
	limit = DEFAULT_LIMIT,
	skipped?: number[],
): Promise<{
	words: PendingView[];
	guide: { identity: string; text: string };
}> {
	const identity = guideIdentity();
	const rows = await openWords(pool, identity, limit, skipped);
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

export function limitOf(url: string): number {
	const raw = Number(new URL(url).searchParams.get("limit"));
	if (!Number.isInteger(raw) || raw <= 0) return DEFAULT_LIMIT;
	return Math.min(raw, MAX_LIMIT);
}

type Submitted =
	| { ok: true; submission: Submission | "invalid" }
	| { ok: false; why: string };

/** HTTP 提交仅校验结构后入队，领域规则校验留待整理任务应用时执行。 */
export async function submit(
	request: Request,
	schedule?: () => Promise<unknown>,
): Promise<Submitted> {
	const raw = await readBody(request, REVIEW_BODY_BYTES);
	if (raw === null) return { ok: false, why: "这份判定太大" };
	let body: unknown;
	try {
		body = JSON.parse(raw);
	} catch {
		return { ok: false, why: "这份判定不是 JSON" };
	}
	return recordDecision(body, submitJudgment, schedule);
}

export function submitReviewTool(
	body: unknown,
	model?: string,
	schedule?: () => Promise<unknown>,
) {
	return recordDecision(body, submitPlacement, schedule, model);
}

async function recordDecision(
	body: unknown,
	write: typeof submitPlacement,
	schedule?: () => Promise<unknown>,
	builtinModel?: string,
): Promise<Submitted> {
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
	const name = builtinModel ? modelJudge(builtinModel) : agentJudge(judge);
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
	const submission = await write(pool, id as number, identity, name, judgment);
	if (submission === "accepted" && schedule) {
		try {
			await schedule();
		} catch (error) {
			console.error("判定已接收，立即整理调度失败：", error);
		}
	}
	return { ok: true, submission };
}

export function reviewReceipt(result: Submitted) {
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
