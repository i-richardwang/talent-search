import "@tanstack/react-start/server-only";
import { profileConfigured } from "#/platform/ai/router";
import { digest } from "#/platform/db/conclusion";
import type { Queryable } from "#/platform/db/transaction";
import { alignment, type SeqPair, systemPrompt } from "./align";
import { extraction, SYSTEM } from "./extract";

/**
 * 语义版本：改了它，全部经历按新版重新解析。同一版本内润色提示词只影响之后的新结论，
 * 已落库的经历保持原样，要换成新提示词的结论须显式刷新。
 */
const EXTRACT_LABEL = "extract-v1";
const ALIGN_LABEL = "align-v1";

/** 没有解析模型时，经历只按原文建索引，水位记成它。 */
export const TEXT_APPLIED = "text";
/** 点名刷新的经历水位记成它：等新结论落库，其间原有的说法与推断照旧可查，没有模型时也不退成原文索引。 */
export const STALE_APPLIED = "stale";
/** 水位末尾带它，表示落库用的是一条未能作答的结论。 */
export const FAILED_MARK = "!";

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

async function sequenceCatalog(client: Queryable) {
	const {
		rows: [catalog],
	} = await client.query<{ tree: SeqPair[]; hash: string }>(`
		select tree, left(encode(sha256(convert_to(tree::text,'UTF8')),'hex'), 16) as hash
		from (
			select coalesce(jsonb_agg(jsonb_build_array(seq_l1,seq_l2)
				order by seq_l1 collate "C",seq_l2 collate "C"), '[]'::jsonb) as tree
			from sequence_catalog
		) s`);
	if (!catalog) throw new Error("未能读取序列目录");
	return catalog;
}

export function extractVersion(): string {
	return `${EXTRACT_LABEL}:${digest(SYSTEM)}`;
}

/** 对齐的提示词随序列目录变：目录指纹在前，目录一变，旧水位按前缀就认得出。 */
function alignVersion(catalogHash: string): string {
	return `${ALIGN_LABEL}:${catalogHash}:${digest(systemPrompt([]))}`;
}

export async function deriveStandard(client: Queryable) {
	const mode = deriveMode();
	const { tree, hash } = await sequenceCatalog(client);
	return {
		mode,
		tree,
		extract: {
			...extraction,
			version: extractVersion(),
			current: `${EXTRACT_LABEL}:`,
		},
		align: {
			...alignment(tree),
			version: alignVersion(hash),
			current: `${ALIGN_LABEL}:${hash}:`,
			/** 不需要模型对齐的经历不随目录变，只认语义版本。 */
			label: `${ALIGN_LABEL}:`,
		},
	};
}

export type DeriveStandard = Awaited<ReturnType<typeof deriveStandard>>;

const EXTERNAL_WORK = "(e.kind='external' and not e.unemployed)";

/** 这一类解析要问模型的经历。 */
export function modelInput(kind: DeriveKind, { tree }: DeriveStandard) {
	if (kind === "extract") return `(${EXTERNAL_WORK} and e.description <> '')`;
	return tree.length ? EXTERNAL_WORK : "false";
}

/** 水位落后于当前版本的经历。 */
export function pendingDerive(
	kind: DeriveKind,
	standard: DeriveStandard,
	bind: (value: unknown) => string,
) {
	if (standard.mode === "text")
		return kind === "extract" ? "(e.extract_applied is null)" : "false";
	const behind = (prefix: string) =>
		`not starts_with(coalesce(e.${kind}_applied, ''), ${bind(prefix)}::text)`;
	if (kind === "extract") return `(${behind(standard.extract.current)})`;
	return `(case when ${EXTERNAL_WORK} then ${behind(standard.align.current)} else ${behind(standard.align.label)} end)`;
}

/** 这段经历在某类解析上还没有结论。 */
export function unanswered(
	kind: DeriveKind,
	standard: DeriveStandard,
	bind: (value: unknown) => string,
) {
	return `not exists (select from conclusion c where c.kind = ${bind(kind)}
		and c.fn_version = ${bind(standard[kind].version)} and c.input_key = e.derive_input_key)`;
}
