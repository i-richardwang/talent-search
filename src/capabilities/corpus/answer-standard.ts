import { createHash } from "node:crypto";
import { z } from "zod";

export function standardOf(system: string, schema: z.ZodType, model?: string) {
	const parts = [system, JSON.stringify(z.toJSONSchema(schema))];
	if (model) parts.unshift(model);
	return createHash("sha256").update(parts.join("\u001f")).digest("hex");
}
