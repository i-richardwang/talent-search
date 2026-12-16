import "@tanstack/react-start/server-only";
import { sqlParameters } from "#/kernel/sql";
import {
	type CorpusClient,
	type CorpusSession,
	inTransaction,
} from "#/platform/db/corpus-session";
import { alignmentOf, type SeqPair } from "./align";
import { inputKeySql, prepareDeriveRequests } from "./derive-requests";
import {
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
import type { CorpusSolver } from "./work-queue";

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
	alignDone: number | null;
	externalPending?: number;
};

async function progressOf(client: CorpusClient, standard: DeriveStandard) {
	const { bind, values } = sqlParameters();
	const extract = pendingDerive("extract", standard, bind);
	const align = pendingDerive("align", standard, bind);
	const {
		rows: [state],
	} = await client.query<DeriveProgress>(
		`select count(*)::int as total,
			count(*) filter (where not ${extract} and not ${align})::int as done,
			count(*) filter (where not ${extract})::int as "extractDone",
			${standard.mode === "text" ? "null" : `count(*) filter (where not ${align})::int`} as "alignDone"
		 from experience e`,
		values,
	);
	if (!state) throw new Error("未能统计经历解析进度");
	return state;
}

export async function progress(client: CorpusClient): Promise<DeriveProgress> {
	const standard = await deriveStandard(client);
	const state = await progressOf(client, standard);
	if (standard.mode === "external") {
		const { rows } = await client.query<{ n: number }>(
			`select count(*)::int as n from derive_request where standard=any($1::text[])
			 and experience_id is not null and result is null and not failed`,
			[[standard.extract.standard, standard.align.standard]],
		);
		state.externalPending = rows[0]?.n ?? 0;
	}
	return state;
}

async function underived(client: CorpusClient, standard: DeriveStandard) {
	const { total, done } = await progressOf(client, standard);
	return total - done;
}

async function parseBatch(
	client: CorpusClient,
	standard: DeriveStandard,
	afterId: number,
): Promise<ParsedRow[]> {
	const { bind, values } = sqlParameters();
	const cursor = bind(afterId);
	const extract = pendingDerive("extract", standard, bind);
	const align = pendingDerive("align", standard, bind);
	const textOnly = standard.mode === "text";
	const ready = (kind: DeriveKind, needed: string, request: string) =>
		`(${needed} and (not ${modelInput(kind, standard)}
			or ${request}.result is not null or ${request}.failed))`;
	const fields = textOnly
		? `null as extraction, null as alignment, ${extract} as extract_ready, false as align_ready`
		: `x.result as extraction, a.result as alignment,
		   ${ready("extract", extract, "x")} as extract_ready,
		   ${ready("align", align, "a")} as align_ready`;
	const joins = textOnly
		? ""
		: `left join derive_request x on x.standard=${bind(standard.extract.standard)} and x.input_key=${inputKeySql}
		   left join derive_request a on a.standard=${bind(standard.align.standard)} and a.input_key=${inputKeySql}`;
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
				${fields}
			from experience e ${joins}
			where e.id > ${cursor} and (${extract} or ${align})
		) s where extract_ready or align_ready order by id limit ${BATCH}`,
		values,
	);
	return rows.map((row) => ({
		row,
		extraction: row.extract_ready
			? textOnly
				? { status: "skipped" }
				: extractionOf(row, row.extraction)
			: undefined,
		sequence: row.align_ready
			? alignmentOf(row, standard.tree, row.alignment)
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
	if (standard.mode === "text") {
		await client.query(
			`update experience e set extract_content_hash=${phraseContentSql} where e.id=any($1::int[])`,
			[ids],
		);
	} else {
		await client.query(
			`update experience e set extract_version=$4,
			 extract_prompt_hash=r.prompt_hash, extract_failed=r.failed,
			 extract_content_hash=${phraseContentSql}
			 from unnest($1::int[], $2::text[], $3::bool[]) as r(id, prompt_hash, failed)
			 where e.id=r.id`,
			[
				ids,
				extracts.map(({ extraction }) =>
					extraction.status === "skipped" ? null : standard.extract.promptHash,
				),
				extracts.map(({ extraction }) => extraction.status === "failed"),
				standard.extract.version,
			],
		);
	}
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
		 align_version=$5,
		 align_prompt_hash=case when ${modelInput("align", standard)} then $6 else null end,
		 align_failed=r.failed, align_catalog_hash=$7
		 from unnest($1::int[], $2::text[], $3::text[], $4::bool[]) as r(id, l1, l2, failed)
		 where e.id=r.id`,
		[
			aligns.map(({ row }) => row.id),
			aligns.map(({ sequence }) => sequence?.[0] ?? ""),
			aligns.map(({ sequence }) => sequence?.[1] ?? ""),
			aligns.map(({ sequence }) => sequence === null),
			standard.align.version,
			standard.align.promptHash,
			standard.catalogHash,
		],
	);
}

async function commitBatch(
	client: CorpusSession["client"],
	standard: DeriveStandard,
	batch: ParsedRow[],
	recordBatch?: RecordBatch,
) {
	await inTransaction(client, async () => {
		await writeExtraction(client, standard, batch);
		await writeAlignment(client, standard, batch);
		await recordBatch?.(client, batch.length);
	});
}

export type DeriveRefresh = {
	retryFailed?: boolean;
	refreshExtract?: boolean;
	refreshAlign?: boolean;
	limit?: number;
};

async function markForRefresh(
	client: CorpusSession["client"],
	standard: DeriveStandard,
	refresh: DeriveRefresh,
) {
	if (standard.mode === "text")
		throw new Error("刷新经历需要配置解析模型或外部解析");
	const { bind, values } = sqlParameters();
	const selected = (kind: DeriveKind, enabled: boolean | undefined) => {
		const predicates = [];
		if (refresh.retryFailed) predicates.push(`e.${kind}_failed`);
		if (enabled)
			predicates.push(
				`e.${kind}_prompt_hash is distinct from ${bind(standard[kind].promptHash)}::text`,
			);
		return predicates.length
			? `(e.${kind}_version is not null and ${modelInput(kind, standard)} and (${predicates.join(" or ")}))`
			: "false";
	};
	return inTransaction(client, async () => {
		const { rows } = await client.query<{
			id: number;
			key: string;
			x: boolean;
			a: boolean;
		}>(
			`select * from (
				select e.id, ${inputKeySql} as key,
					${selected("extract", refresh.refreshExtract)} as x,
					${selected("align", refresh.refreshAlign)} as a
				from experience e
			) s where x or a order by id limit ${bind(refresh.limit ?? null)}`,
			values,
		);
		for (const [kind, flag] of [
			["extract", "x"],
			["align", "a"],
		] as const) {
			const targets = rows.filter((row) => row[flag]);
			if (!targets.length) continue;
			await client.query(
				`delete from derive_request where standard=$1 and input_key=any($2::text[])
				 and failed`,
				[standard[kind].standard, targets.map(({ key }) => key)],
			);
			await client.query(
				`update experience set ${kind}_version=null where id=any($1::int[])`,
				[targets.map(({ id }) => id)],
			);
		}
		return rows.length;
	});
}

// 拿回写者锁后按最新目录重新登记请求，覆盖模型作答期间可能发生的同步变更。
async function prepare(client: CorpusClient, loaded?: DeriveStandard) {
	const standard = loaded ?? (await deriveStandard(client));
	if (standard.mode === "text") {
		await client.query(
			"delete from derive_request where result is null and not failed",
		);
	} else {
		await prepareDeriveRequests(client, standard);
	}
	return standard;
}

type DeriveOutcome = { done: number; left: number };

type DeriveRun = {
	budgetMs: number;
	/** 内置模型解析时领题作答的处理器，在写者锁之外运行。 */
	solve: CorpusSolver;
	recordBatch?: RecordBatch;
	refresh?: DeriveRefresh;
};

export async function derive(
	session: CorpusSession,
	report: Report,
	{ budgetMs, solve, recordBatch, refresh }: DeriveRun,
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
			 and q.experience_id is not null and q.result is null and not q.failed)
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
						await solve(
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
		report("  未配置解析模型，为新经历建立原文索引");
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
		report(`  已处理 ${done}/${total} 段`);
	}
	report("");
	const left = await underived(client, standard);
	report(left > 0 ? `本轮结束，剩余待解析 ${left} 段` : "全部解析完成");
	if (agentFailure) throw agentFailure.error;
	return { done, left };
}
