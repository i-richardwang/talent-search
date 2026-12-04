import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { chatConfigured } from "#/server/chat";
import { alignment, type SeqPair } from "./align";
import { extraction } from "./extract";
import { PHRASING } from "./route-texts";
import type { CorpusClient } from "./session";

export function deriveMode() {
	const mode = process.env.DERIVE_MODE?.trim() || "model";
	if (mode === "external") return mode;
	if (mode === "model") return chatConfigured() ? "model" : "text";
	throw new Error("DERIVE_MODE 只支持 model 或 external");
}

export function deriveToken() {
	const token = process.env.DERIVE_TOKEN?.trim();
	return token && token !== process.env.REVIEW_TOKEN?.trim()
		? token
		: undefined;
}

export async function currentTree(client: CorpusClient): Promise<SeqPair[]> {
	const { rows } = await client.query<SeqPair>({
		text: "select seq_l1, seq_l2 from sequence_catalog",
		rowMode: "array",
	});
	// 固定字典序排序，确保提示词与解析版本哈希确定。
	return rows.sort((a, b) => {
		const left = a.join("\u001f");
		const right = b.join("\u001f");
		return left < right ? -1 : left > right ? 1 : 0;
	});
}

/** 计算语料解析版本：不包含模型名与执行方，换模型不作废同标准结果。 */
export async function deriveStandard(client: CorpusClient) {
	const mode = deriveMode();
	const parts = [PHRASING];
	const tree = mode === "text" ? [] : await currentTree(client);
	const align = alignment(tree);
	if (mode !== "text")
		parts.push(extraction.standard, extraction.wordRules, align.standard);
	const version = createHash("sha256")
		.update(parts.join("\u001f"))
		.digest("hex");
	return { mode, version, tree, extract: extraction, align };
}

export type DeriveStandard = Awaited<ReturnType<typeof deriveStandard>>;

export const UNDERIVED = `e.derived_identity is distinct from $1
	and not exists (select 1 from experience_next n
		where n.experience_id = e.id and n.derived_identity = $1)`;
