import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { chatConfigured } from "#/server/chat";
import { alignment, type SeqPair } from "./align";
import { extraction } from "./extract";
import type { CorpusClient } from "./session";

export const EXTRACT_SCHEMA_VERSION = 1;
export const ALIGN_SCHEMA_VERSION = 1;
const TEXT_VERSION = 0;

export type DeriveKind = "extract" | "align";
export const DERIVE_KINDS = ["extract", "align"] as const;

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

async function sequenceCatalog(client: CorpusClient) {
	const {
		rows: [catalog],
	} = await client.query<{ tree: SeqPair[]; hash: string }>(`
		select tree, encode(sha256(convert_to(tree::text,'UTF8')),'hex') as hash
		from (
			select coalesce(jsonb_agg(jsonb_build_array(seq_l1,seq_l2)
				order by seq_l1 collate "C",seq_l2 collate "C"), '[]'::jsonb) as tree
			from sequence_catalog
		) s`);
	if (!catalog) throw new Error("未能读取序列目录");
	return catalog;
}

export async function currentTree(client: CorpusClient) {
	return (await sequenceCatalog(client)).tree;
}

function versioned<T extends { standard: string }>(spec: T, version: number) {
	const promptHash = spec.standard;
	const standard = createHash("sha256")
		.update(`${version}:${promptHash}`)
		.digest("hex");
	return { ...spec, version, promptHash, standard };
}

export async function deriveStandard(client: CorpusClient) {
	const mode = deriveMode();
	const { tree, hash: catalogHash } = await sequenceCatalog(client);
	return {
		mode,
		tree,
		catalogHash,
		extract: versioned(extraction, EXTRACT_SCHEMA_VERSION),
		align: versioned(alignment(tree), ALIGN_SCHEMA_VERSION),
	};
}

export type DeriveStandard = Awaited<ReturnType<typeof deriveStandard>>;

export const EXTERNAL_WORK = "e.kind='external' and not e.unemployed";

export function modelInput(kind: DeriveKind, { tree }: DeriveStandard) {
	if (kind === "extract") return `(${EXTERNAL_WORK} and e.description <> '')`;
	return tree.length ? `(${EXTERNAL_WORK})` : "false";
}

export function pendingDerive(
	kind: DeriveKind,
	standard: DeriveStandard,
	catalog: string,
) {
	const column = `e.${kind}_version`;
	const current = standard[kind].version;
	const changed = `${column} is distinct from ${current}`;
	if (standard.mode === "text") {
		// 暂无模型时保留已有模型结果，仅为新经历建立可检索说法。
		return `(${column} is null or (not (${EXTERNAL_WORK}) and ${changed}))`;
	}
	const catalogChanged =
		kind === "align"
			? ` or ((${EXTERNAL_WORK}) and e.align_catalog_hash is distinct from ${catalog})`
			: "";
	return `(${changed}${catalogChanged})`;
}

export function appliedVersion(kind: DeriveKind, standard: DeriveStandard) {
	return standard.mode === "text" ? TEXT_VERSION : standard[kind].version;
}
