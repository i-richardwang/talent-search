import "@tanstack/react-start/server-only";
import type { PoolClient } from "pg";
import { DomainError } from "#/kernel/errors";
import { sqlParameters } from "#/kernel/sql";
import type { DeriveProgress } from "#/kernel/task";
import { pool } from "#/platform/db";
import { type Queryable, withTransaction } from "#/platform/db/transaction";
import { alignmentOf, type SeqPair } from "./align";
import {
	DERIVE_KINDS,
	type DeriveKind,
	type DeriveStandard,
	deriveStandard,
	deriveToken,
	FAILED_MARK,
	modelInput,
	pendingDerive,
	STALE_APPLIED,
	TEXT_APPLIED,
	unanswered,
} from "./derive-standard";
import {
	type DeriveInput,
	type ExtractionResult,
	extractionOf,
} from "./extract";
import { linkingPhrases } from "./phrases";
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

async function progressOf(client: Queryable, standard: DeriveStandard) {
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

/** 每类解析里还等着结论的输入数：同样的文字只算一次。 */
async function awaitingAnswers(client: Queryable, standard: DeriveStandard) {
	const waiting = new Map<DeriveKind, number>();
	if (standard.mode === "text") return waiting;
	for (const kind of DERIVE_KINDS) {
		const { bind, values } = sqlParameters();
		const { rows } = await client.query<{ n: number }>(
			`select count(distinct e.derive_input_key)::int as n from experience e
			 where ${modelInput(kind, standard)} and ${pendingDerive(kind, standard, bind)}
				and ${unanswered(kind, standard, bind)}`,
			values,
		);
		if (rows[0]?.n) waiting.set(kind, rows[0].n);
	}
	return waiting;
}

export async function progress(client: Queryable): Promise<DeriveProgress> {
	const standard = await deriveStandard(client);
	const state = await progressOf(client, standard);
	if (standard.mode === "external") {
		const waiting = await awaitingAnswers(client, standard);
		state.externalPending = [...waiting.values()].reduce((a, b) => a + b, 0);
	}
	return state;
}

async function underived(client: Queryable, standard: DeriveStandard) {
	const { total, done } = await progressOf(client, standard);
	return total - done;
}

/** 取一批水位落后、结论已到的经历并锁住这几行；别的事务正在改的行跳过，留给下一轮。 */
async function parseBatch(
	client: Queryable,
	standard: DeriveStandard,
	afterId: number,
): Promise<ParsedRow[]> {
	const { bind, values } = sqlParameters();
	const cursor = bind(afterId);
	const extract = pendingDerive("extract", standard, bind);
	const align = pendingDerive("align", standard, bind);
	const textOnly = standard.mode === "text";
	const ready = (kind: DeriveKind, needed: string, answer: string) =>
		`(${needed} and (not ${modelInput(kind, standard)} or ${answer}.input_key is not null))`;
	const extractReady = textOnly ? extract : ready("extract", extract, "x");
	const alignReady = textOnly ? "false" : ready("align", align, "a");
	const answers = (kind: DeriveKind, alias: string) =>
		`left join conclusion ${alias} on ${alias}.kind=${bind(kind)}
			and ${alias}.fn_version=${bind(standard[kind].version)} and ${alias}.input_key=e.derive_input_key`;
	const { rows } = await client.query<
		StoredRow & {
			extraction: unknown;
			alignment: unknown;
			extract_ready: boolean;
			align_ready: boolean;
		}
	>(
		`select e.id,e.kind,e.unemployed,e.company,e.title,e.description,e.seq_l1,e.seq_l2,e.seq_l3,
			${textOnly ? "null" : "x.output"} as extraction, ${textOnly ? "null" : "a.output"} as alignment,
			${extractReady} as extract_ready, ${alignReady} as align_ready
		 from experience e
		 ${textOnly ? "" : `${answers("extract", "x")} ${answers("align", "a")}`}
		 where e.id > ${cursor} and (${extractReady} or ${alignReady})
		 order by e.id limit ${BATCH} for update of e skip locked`,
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

type RecordBatch = (client: Queryable, segments: number) => Promise<void>;

const applied = (version: string, failed: boolean) =>
	failed ? `${version}${FAILED_MARK}` : version;

async function writeExtraction(
	client: Queryable,
	standard: DeriveStandard,
	batch: ParsedRow[],
) {
	const extracts = batch.flatMap(({ row, extraction }) =>
		extraction ? [{ row, extraction }] : [],
	);
	if (!extracts.length) return;
	const { texts, links } = phrasePlan(extracts);
	const ids = extracts.map(({ row }) => row.id);
	await linkingPhrases(client);
	// 按固定顺序插入：两个事务各自插入同一批新说法时不会互相等成死锁。
	await client.query(
		`insert into phrase (text) select t from unnest($1::text[]) as t order by t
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
		`update experience e set extract_applied=r.applied
		 from unnest($1::int[], $2::text[]) as r(id, applied) where e.id=r.id`,
		[
			ids,
			extracts.map(({ extraction }) =>
				standard.mode === "text"
					? TEXT_APPLIED
					: applied(standard.extract.version, extraction.status === "failed"),
			),
		],
	);
}

async function writeAlignment(
	client: Queryable,
	standard: DeriveStandard,
	batch: ParsedRow[],
) {
	const aligns = batch.filter(({ sequence }) => sequence !== undefined);
	if (!aligns.length) return;
	await client.query(
		`update experience e set seq_inferred_l1=r.l1, seq_inferred_l2=r.l2, align_applied=r.applied
		 from unnest($1::int[], $2::text[], $3::text[], $4::text[]) as r(id, l1, l2, applied)
		 where e.id=r.id`,
		[
			aligns.map(({ row }) => row.id),
			aligns.map(({ sequence }) => sequence?.[0] ?? ""),
			aligns.map(({ sequence }) => sequence?.[1] ?? ""),
			aligns.map(({ sequence }) =>
				applied(standard.align.version, sequence === null),
			),
		],
	);
}

export type DeriveRefresh = {
	retryFailed?: boolean;
	refreshExtract?: boolean;
	refreshAlign?: boolean;
	limit?: number;
};

/** 把选中的经历标成待刷新：未能作答的结论删掉重问，其余按当前版本另取结论。 */
async function markForRefresh(
	client: PoolClient,
	standard: DeriveStandard,
	refresh: DeriveRefresh,
) {
	if (standard.mode === "text")
		throw new DomainError("刷新经历需要配置解析模型或外部解析");
	const { bind, values } = sqlParameters();
	const selected = (kind: DeriveKind, enabled: boolean | undefined) => {
		const predicates = [];
		if (refresh.retryFailed)
			predicates.push(`right(e.${kind}_applied, 1) = '${FAILED_MARK}'`);
		if (enabled)
			predicates.push(
				`e.${kind}_applied is distinct from ${bind(standard[kind].version)}::text`,
			);
		return predicates.length
			? `(e.${kind}_applied is not null and e.${kind}_applied <> '${STALE_APPLIED}'
				and ${modelInput(kind, standard)} and (${predicates.join(" or ")}))`
			: "false";
	};
	const { rows } = await client.query<{
		id: number;
		key: string;
		x: boolean;
		a: boolean;
	}>(
		`select * from (
			select e.id, e.derive_input_key as key,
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
			`delete from conclusion where kind=$1 and fn_version=$2 and input_key=any($3::text[]) and failed`,
			[kind, standard[kind].version, targets.map(({ key }) => key)],
		);
		await client.query(
			`update experience set ${kind}_applied=$2 where id=any($1::int[])`,
			[targets.map(({ id }) => id), STALE_APPLIED],
		);
	}
	return rows.length;
}

type DeriveOutcome = { done: number; left: number };

type DeriveRun = {
	budgetMs: number;
	/** 内置模型解析时逐条作答并写结论的处理器；它不在任何事务或锁里运行。 */
	solve: CorpusSolver;
	recordBatch?: RecordBatch;
	refresh?: DeriveRefresh;
};

/**
 * 两步互不等待：先让缺结论的输入拿到结论（内置模型作答，或外部交回），
 * 再把已到的结论按批落到说法与推断序列上。每批一个事务、只锁这一批的经历行。
 */
export async function derive(
	report: Report,
	{ budgetMs, solve, recordBatch, refresh }: DeriveRun,
): Promise<DeriveOutcome> {
	const deadline = Date.now() + budgetMs;

	let standard = await deriveStandard(pool);
	if (standard.mode === "external" && !deriveToken())
		throw new Error(
			"外部解析需要独立的 DERIVE_TOKEN，请使用与 REVIEW_TOKEN 不同的凭据",
		);
	if (refresh) {
		const loaded = standard;
		const marked = await withTransaction((client) =>
			markForRefresh(client, loaded, refresh),
		);
		report(`  已标记 ${marked} 段待刷新`);
	}
	let agentFailure: { error: unknown } | undefined;
	if (standard.mode === "model") {
		const kinds = [...(await awaitingAnswers(pool, standard)).keys()];
		for (const [index, kind] of kinds.entries()) {
			const now = Date.now();
			if (now >= deadline) break;
			try {
				await solve.derive(
					kind,
					report,
					now + (deadline - now) / (kinds.length - index),
				);
			} catch (error) {
				agentFailure ??= { error };
			}
		}
		// 模型作答期间同步可能换了序列目录，落库按最新的版本取结论。
		if (kinds.length) standard = await deriveStandard(pool);
	}
	const total = await underived(pool, standard);
	if (standard.mode === "text")
		report("  未配置解析模型，为新经历建立原文索引");
	report(`  待解析 ${total} 段`);

	let done = 0;
	let afterId = 0;
	const loaded = standard;
	while (afterId === 0 || Date.now() < deadline) {
		const batch = await withTransaction(async (client) => {
			const rows = await parseBatch(client, loaded, afterId);
			await writeExtraction(client, loaded, rows);
			await writeAlignment(client, loaded, rows);
			if (rows.length) await recordBatch?.(client, rows.length);
			return rows;
		});
		const last = batch.at(-1);
		if (!last) break;
		afterId = last.row.id;
		const failed = batch.filter(
			({ extraction, sequence }) =>
				extraction?.status === "failed" || sequence === null,
		).length;
		if (failed > 0) report(`  ${failed} 段存在无法解析的结果，已记录`);
		done += batch.length;
		report(`  已处理 ${done}/${total} 段`);
	}
	report("");
	const left = await underived(pool, standard);
	report(left > 0 ? `本轮结束，剩余待解析 ${left} 段` : "全部解析完成");
	if (agentFailure) throw agentFailure.error;
	return { done, left };
}
