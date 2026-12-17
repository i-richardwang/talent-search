import "@tanstack/react-start/server-only";
import { createHash } from "node:crypto";
import { profileConfigured } from "#/platform/ai/router";
import type { CorpusClient } from "#/platform/db/corpus-session";
import { alignment, type SeqPair } from "./align";
import { extraction } from "./extract";

const EXTRACT_SCHEMA_VERSION = 1;
const ALIGN_SCHEMA_VERSION = 1;

export type DeriveKind = "extract" | "align";
export const DERIVE_KINDS = ["extract", "align"] as const;

type Env = NodeJS.ProcessEnv;

/** 不连数据库也能判定，部署体检按同一套规则核对待查配置。 */
export function deriveMode(env: Env = process.env) {
	const mode = env.DERIVE_MODE?.trim() || "model";
	if (mode === "external") return mode;
	if (mode === "model")
		return profileConfigured("extract", env) ? "model" : "text";
	throw new Error("DERIVE_MODE 只支持 model 或 external");
}

export function deriveToken(env: Env = process.env) {
	const token = env.DERIVE_TOKEN?.trim();
	return token && token !== env.REVIEW_TOKEN?.trim() ? token : undefined;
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

const EXTERNAL_WORK = "(e.kind='external' and not e.unemployed)";

export function modelInput(kind: DeriveKind, { tree }: DeriveStandard) {
	if (kind === "extract") return `(${EXTERNAL_WORK} and e.description <> '')`;
	return tree.length ? EXTERNAL_WORK : "false";
}

export function pendingDerive(
	kind: DeriveKind,
	standard: DeriveStandard,
	bind: (value: unknown) => string,
) {
	if (standard.mode === "text")
		return kind === "extract"
			? "(e.extract_version is null and e.extract_content_hash is null)"
			: "false";

	const versionChanged = `e.${kind}_version is distinct from ${bind(standard[kind].version)}::int`;
	if (kind === "extract") return `(${versionChanged})`;
	const catalogChanged = `e.align_catalog_hash is distinct from ${bind(standard.catalogHash)}::text`;
	return `(${versionChanged} or (${EXTERNAL_WORK} and ${catalogChanged}))`;
}
