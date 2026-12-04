import { createHash } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";

export function criterionKey(criterion: string): string {
	return createHash("sha256").update(criterion).digest("hex");
}

export const SEGMENT_CONTENT: SQL = sql`(e.content_key || coalesce(e.derived_identity, ''))`;
