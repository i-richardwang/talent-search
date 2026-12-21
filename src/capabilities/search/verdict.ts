import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { ASSESS_RUBRIC } from "#/kernel/search/verification";
import { profileModel } from "#/platform/ai/router";
import { inputKey } from "#/platform/db/conclusion";

export function rubricFingerprint(rubric: string): string {
	return createHash("sha256").update(rubric).digest("hex").slice(0, 8);
}

const FINGERPRINT = rubricFingerprint(ASSESS_RUBRIC);

/** 规约文本或模型一变，旧结论自动失配，无需手工升版本。 */
export function rubricVersion(): string {
	return `assess-v3:${FINGERPRINT}:${profileModel("assess")}`;
}

export function criterionKey(criterion: string): string {
	return createHash("sha256").update(criterion).digest("hex");
}

/** 一段经历交给核验的内容指纹：原文、抽取结论的版本或推断序列一变，旧结论自动失配。 */
export const SEGMENT_CONTENT: SQL = sql`md5(jsonb_build_array(e.content_key, coalesce(e.extract_applied, ''), e.seq_inferred_l1, e.seq_inferred_l2)::text)`;

/** 核验结论在结论表里的输入键：判据与经历内容指纹。 */
export function verdictKey(criterion: string, content: string): string {
	return inputKey(criterionKey(criterion), content);
}

export const verdictKeySql = (criterionKey: SQL): SQL =>
	sql`encode(sha256(convert_to(${criterionKey} || E'\\x1f' || ${SEGMENT_CONTENT}, 'UTF8')), 'hex')`;
