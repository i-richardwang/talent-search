import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { profileModel } from "#/platform/ai/router";

export function rubricVersion(): string {
	return `assess-v2:${profileModel("assess")}`;
}

export function criterionKey(criterion: string): string {
	return createHash("sha256").update(criterion).digest("hex");
}

export const SEGMENT_CONTENT: SQL = sql`md5(jsonb_build_array(e.content_key, coalesce(e.extract_content_hash, md5('[]')), e.seq_inferred_l1, e.seq_inferred_l2)::text)`;
