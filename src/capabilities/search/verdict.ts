import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { ASSESS_RUBRIC } from "#/kernel/search/verification";
import { profileModel } from "#/platform/ai/router";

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

export const SEGMENT_CONTENT: SQL = sql`md5(jsonb_build_array(e.content_key, coalesce(e.extract_content_hash, md5('[]')), e.seq_inferred_l1, e.seq_inferred_l2)::text)`;
