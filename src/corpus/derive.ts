import "@tanstack/react-start/server-only";
import { runCorpusAgent } from "#/server/corpus-agent";
import { alignmentOf, type SeqPair } from "./align";
import { inputKeySql, prepareDeriveRequests } from "./derive-requests";
import {
	appliedVersion,
	DERIVE_KINDS,
	type DeriveKind,
	type DeriveStandard,
	deriveStandard,
	deriveToken,
	modelInput,
	pendingDerive,
} from "./derive-standard";
import {
	type DeriveInput,
	type ExtractionResult,
	extractionOf,
} from "./extract";
import { phraseContentSql, prunePhrases } from "./phrases";
import type { ExperienceRow } from "./pipeline";
import type { Report } from "./report";
import { type Phrasing, phrasesOf } from "./route-texts";
import type { CorpusClient, CorpusSession } from "./session";

const BATCH = 200;

type StoredRow = DeriveInput &
	Pick<ExperienceRow, "seq_l1" | "seq_l2" | "seq_l3"> & { id: number };

type ParsedRow = {
	row: StoredRow;
	extraction?: ExtractionResult;
	sequence?: SeqPair | null;
};

type Link = Phrasing & { experienceId: number };

export function phrasePlan(
	batch: { row: StoredRow; extraction: ExtractionResult }[],
): {
	texts: string[];
	links: Link[];
} {
	const links: Link[] = [];
	for (const { row, extraction } of batch) {
		const phrasings = phrasesOf(
			{
				kind: row.kind,
				unemployed: row.unemployed,
				title: row.title,
				seqL1: row.seq_l1,
				seqL2: row.seq_l2,
				seqL3: row.seq_l3,
				description: row.description,
			},
			extraction.status === "done" ? extraction.value : null,
		);
		for (const p of phrasings) links.push({ experienceId: row.id, ...p });
	}
	return { texts: [...new Set(links.map((link) => link.text))], links };
}

export type DeriveProgress = {
	total: number;
	done: number;
	extractDone: number;
	alignDone: number;
	externalPending?: number;
};

function pending(standard: DeriveStandard) {
	return {
		x: pendingDerive("extract", standard, "$1"),
		a: pendingDerive("align", standard, "$1"),
	};
}

export async function progress(client: CorpusClient): Promise<DeriveProgress> {
	const standard = await deriveStandard(client);
	const { x, a } = pending(standard);
	const {
		rows: [state],
	} = await client.query<DeriveProgress>(
		`select count(*)::int as total,
			count(*) filter (where not ${x} and not ${a})::int as done,
			count(*) filter (where not ${x})::int as "extractDone",
			count(*) filter (where not ${a})::int as "alignDone"
		 from experience e where $1::text is not null`,
		[standard.catalogHash],
	);
	if (!state) throw new Error("未能统计经历解析进度");
	if (standard.mode === "external") {
		const { rows } = await client.query<{ n: number }>(
			`select count(*)::int as n from derive_request where standard=any($1::text[])
			 and experience_id is not null and result is null and failed_version is null`,
			[[standard.extract.standard, standard.align.standard]],
		);
		state.externalPending = rows[0]?.n ?? 0;
	}
	return state;
}

async function underived(client: CorpusClient, standard: DeriveStandard) {
	const { x, a } = pending(standard);
	const { rows } = await client.query<{ n: number }>(
		`select count(*)::int as n from experience e where $1::text is not null and (${x} or ${a})`,
		[standard.catalogHash],
	);
	return rows[0]?.n ?? 0;
}

async function parseBatch(
	client: CorpusClient,
	standard: DeriveStandard,
	afterId: number,
): Promise<ParsedRow[]> {
	const { x, a } = pending(standard);
	const ready = (kind: DeriveKind, needed: string, request: string) =>
		standard.mode === "text"
			? needed
			: `(${needed} and (not ${modelInput(kind, standard)}
				or ${request}.result is not null or ${request}.failed_version is not null))`;
	const { rows } = await client.query<
		StoredRow & {
			extraction: unknown;
			alignment: unknown;
			extract_ready: boolean;
			align_ready: boolean;
		}
	>(
		`select * from (
			select e.id,e.kind,e.unemployed,e.company,e.title,e.description,e.seq_l1,e.seq_l2,e.seq_l3,
				x.result as extraction, a.result as alignment,
				${ready("extract", x, "x")} as extract_ready,
				${ready("align", a, "a")} as align_ready
			from experience e
			left join derive_request x on x.standard=$3 and x.input_key=${inputKeySql}
			left join derive_request a on a.standard=$4 and a.input_key=${inputKeySql}
			where $1::text is not null and e.id > $2 and (${x} or ${a})
		) s where extract_ready or align_ready order by id limit ${BATCH}`,
		[
			standard.catalogHash,
			afterId,
			standard.extract.standard,
			standard.align.standard,
		],
	);
	return rows.map((row) => ({
		row,
		extraction: row.extract_ready
			? standard.mode === "text"
				? { status: "skipped" }
				: extractionOf(row, row.extraction)
			: undefined,
		sequence: row.align_ready
			? standard.mode === "text"
				? ["", ""]
				: alignmentOf(row, standard.tree, row.alignment)
			: undefined,
	}));
}

type RecordBatch = (client: CorpusClient, segments: number) => Promise<void>;

async function writeExtraction(
	client: CorpusClient,
	standard: DeriveStandard,
	batch: ParsedRow[],
) {
	const extracts = batch.flatMap(({ row, extraction }) =>
		extraction ? [{ row, extraction }] : [],
	);
	if (!extracts.length) return;
	const { texts, links } = phrasePlan(extracts);
	const ids = extracts.map(({ row }) => row.id);
	await client.query(
		`insert into phrase (text) select * from unnest($1::text[])
		 on conflict (text_key) do nothing`,
		[texts],
	);
	await client.query(
		"delete from experience_phrase where experience_id=any($1::int[])",
		[ids],
	);
	await client.query(
		`insert into experience_phrase (experience_id, route, phrase_id, engagement)
		 select l.experience_id, l.route, p.id, l.engagement
		 from unnest($1::int[], $2::text[], $3::text[], $4::text[]) as l(experience_id, route, text, engagement)
		 join phrase p on p.text_key=md5(l.text)
		 on conflict do nothing`,
		[
			links.map((link) => link.experienceId),
			links.map((link) => link.route),
			links.map((link) => link.text),
			links.map((link) => link.engagement),
		],
	);
	await client.query(
		`update experience e set
		 extract_version=case when ${modelInput("extract", standard)} then $3::int else $4::int end,
		 extract_prompt_hash=case when ${modelInput("extract", standard)} then $5 else null end,
		 extract_failed=r.failed, extract_content_hash=${phraseContentSql}
		 from unnest($1::int[], $2::bool[]) as r(id, failed)
		 where e.id=r.id`,
		[
			ids,
			extracts.map(({ extraction }) => extraction.status === "failed"),
			appliedVersion("extract", standard),
			standard.extract.version,
			standard.mode === "text" ? null : standard.extract.promptHash,
		],
	);
	await prunePhrases(client);
}

async function writeAlignment(
	client: CorpusClient,
	standard: DeriveStandard,
	batch: ParsedRow[],
) {
	const aligns = batch.filter(({ sequence }) => sequence !== undefined);
	if (!aligns.length) return;
	await client.query(
		`update experience e set seq_inferred_l1=r.l1, seq_inferred_l2=r.l2,
		 align_version=case when ${modelInput("align", standard)} then $5::int else $6::int end,
		 align_prompt_hash=case when ${modelInput("align", standard)} then $7 else null end,
		 align_failed=r.failed, align_catalog_hash=$8
		 from unnest($1::int[], $2::text[], $3::text[], $4::bool[]) as r(id, l1, l2, failed)
		 where e.id=r.id`,
		[
			aligns.map(({ row }) => row.id),
			aligns.map(({ sequence }) => sequence?.[0] ?? ""),
			aligns.map(({ sequence }) => sequence?.[1] ?? ""),
			aligns.map(({ sequence }) => sequence === null),
			appliedVersion("align", standard),
			standard.align.version,
			standard.mode === "text" ? null : standard.align.promptHash,
			standard.catalogHash,
		],
	);
}

async function commitBatch(
	client: CorpusClient,
	standard: DeriveStandard,
	batch: ParsedRow[],
	recordBatch?: RecordBatch,
) {
	await client.query("begin");
	try {
		await writeExtraction(client, standard, batch);
		await writeAlignment(client, standard, batch);
		await recordBatch?.(client, batch.length);
		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	}
}

export type DeriveRefresh = {
	retryFailed?: boolean;
	refreshExtract?: boolean;
	refreshAlign?: boolean;
	limit?: number;
};

async function markForRefresh(
	client: CorpusClient,
	standard: DeriveStandard,
	refresh: DeriveRefresh,
) {
	if (standard.mode === "text")
		throw new Error("刷新经历需要配置解析模型或外部解析");
	const selected = (
		kind: DeriveKind,
		enabled: boolean | undefined,
		hash: string,
	) => {
		const predicates = [];
		if (refresh.retryFailed) predicates.push(`e.${kind}_failed`);
		if (enabled)
			predicates.push(`e.${kind}_prompt_hash is distinct from ${hash}`);
		return predicates.length
			? `(e.${kind}_version > 0 and ${modelInput(kind, standard)} and (${predicates.join(" or ")}))`
			: "false";
	};
	await client.query("begin");
	try {
		const { rows } = await client.query<{
			id: number;
			key: string;
			x: boolean;
			a: boolean;
		}>(
			`select * from (
				select e.id, ${inputKeySql} as key,
					${selected("extract", refresh.refreshExtract, "$1")} as x,
					${selected("align", refresh.refreshAlign, "$2")} as a
				from experience e where $1::text is not null and $2::text is not null
			) s where x or a order by id limit $3`,
			[
				standard.extract.promptHash,
				standard.align.promptHash,
				refresh.limit ?? null,
			],
		);
		for (const [kind, flag] of [
			["extract", "x"],
			["align", "a"],
		] as const) {
			const targets = rows.filter((row) => row[flag]);
			if (!targets.length) continue;
			await client.query(
				`delete from derive_request where standard=$1 and input_key=any($2::text[])
				 and failed_version is not null`,
				[standard[kind].standard, targets.map(({ key }) => key)],
			);
			await client.query(
				`update experience set ${kind}_version=0 where id=any($1::int[])`,
				[targets.map(({ id }) => id)],
			);
		}
		await client.query("commit");
		return rows.length;
	} catch (error) {
		await client.query("rollback");
		throw error;
	}
}

// 拿回写者锁后按最新目录重新登记请求，覆盖模型作答期间可能发生的同步变更。
async function prepare(client: CorpusClient, loaded?: DeriveStandard) {
	const standard = loaded ?? (await deriveStandard(client));
	if (standard.mode === "text") {
		await client.query(
			"delete from derive_request where result is null and failed_version is null",
		);
	} else {
		await prepareDeriveRequests(client, standard);
	}
	return standard;
}

type DeriveOutcome = { done: number; left: number };

export async function derive(
	session: CorpusSession,
	report: Report,
	budgetMs: number,
	recordBatch?: RecordBatch,
	refresh?: DeriveRefresh,
): Promise<DeriveOutcome> {
	const { client } = session;
	const deadline = Date.now() + budgetMs;

	let standard = await deriveStandard(client);
	if (standard.mode === "external" && !deriveToken())
		throw new Error(
			"外部解析需要独立的 DERIVE_TOKEN，请使用与 REVIEW_TOKEN 不同的凭据",
		);
	if (refresh) {
		const marked = await markForRefresh(client, standard, refresh);
		report(`  已标记 ${marked} 段待刷新`);
	}
	standard = await prepare(client, standard);
	let agentFailure: { error: unknown } | undefined;
	if (standard.mode === "model") {
		const { rows } = await client.query<{ kind: "extract" | "align" }>(
			`select kind from unnest($1::text[],$2::text[]) as s(kind,standard)
			 where exists(select 1 from derive_request q where q.standard=s.standard
			 and q.experience_id is not null and q.result is null and q.failed_version is null)
			 order by array_position($1,kind)`,
			[DERIVE_KINDS, [standard.extract.standard, standard.align.standard]],
		);
		if (rows.length) {
			agentFailure = await session.outsideWriter(async () => {
				let failure: { error: unknown } | undefined;
				for (const [index, { kind }] of rows.entries()) {
					const now = Date.now();
					if (now >= deadline) break;
					try {
						await runCorpusAgent(
							kind,
							report,
							now + (deadline - now) / (rows.length - index),
						);
					} catch (error) {
						failure ??= { error };
					}
				}
				return failure;
			});
			standard = await prepare(client);
		}
	}
	const total = await underived(client, standard);
	if (standard.mode === "text")
		report("  未配置抽取模型，新经历按整段原文处理");
	report(`  待解析 ${total} 段`);

	let done = 0;
	let afterId = 0;
	while (afterId === 0 || Date.now() < deadline) {
		const batch = await parseBatch(client, standard, afterId);
		const last = batch.at(-1);
		if (!last) break;
		afterId = last.row.id;
		await commitBatch(client, standard, batch, recordBatch);
		const failed = batch.filter(
			({ extraction, sequence }) =>
				extraction?.status === "failed" || sequence === null,
		).length;
		if (failed > 0) report(`  ${failed} 段存在无法解析的结果，已记录`);
		done += batch.length;
		report(`  已解析 ${done}/${total} 段`);
	}
	report("");
	const left = await underived(client, standard);
	report(
		left > 0 ? `这一轮到此为止，还剩 ${left} 段下一轮接着` : "全部解析完毕",
	);
	if (agentFailure) throw agentFailure.error;
	return { done, left };
}
