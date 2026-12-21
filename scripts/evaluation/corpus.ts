import { solveCorpusQueue } from "#/agents/corpus/solver";
import type { SeqPair } from "#/capabilities/corpus/align";
import {
	inputKeySql,
	prepareDeriveRequests,
} from "#/capabilities/corpus/derive-requests";
import { deriveStandard } from "#/capabilities/corpus/derive-standard";
import { type DeriveInput, extractionOf } from "#/capabilities/corpus/extract";
import { collect, judged, type Question } from "#/capabilities/corpus/judgment";
import type { Report } from "#/capabilities/corpus/report";
import { guideIdentity } from "#/capabilities/corpus/review-guide";
import { pool } from "#/platform/db";
import { ownerOf } from "./schema-name";

async function requireIsolatedCorpus() {
	const { rows } = await pool.query<{ schema: string }>(
		"select current_schema() as schema",
	);
	const schema = rows[0]?.schema ?? "";
	if (schema.endsWith("_catalog") || ownerOf(schema) !== process.pid)
		throw new Error("验收用例只能写入本进程的临时语料库");
}

export async function experienceAnswers(
	kind: "extract" | "align",
	rows: DeriveInput[],
	tree: SeqPair[],
	report: Report,
) {
	await requireIsolatedCorpus();
	const client = await pool.connect();
	let standard: string;
	try {
		await client.query("begin");
		await client.query("delete from derive_request");
		await client.query("delete from person");
		await client.query("delete from sequence_catalog");
		await client.query(
			"insert into sequence_catalog select * from unnest($1::text[],$2::text[])",
			[tree.map((r) => r[0]), tree.map((r) => r[1])],
		);
		await client.query(
			"insert into person(person_id) select n::text from generate_series(1,$1::int) n",
			[rows.length],
		);
		// 资料编号与人员编号取同一个序号，经历按序号挂到各自的资料上。
		await client.query(
			`insert into profile_source(id,person_id,source_kind,visibility,org_path,active,captured_day,name)
			select n::text,n::text,'hris','org','',true,current_date,'验收样例' from generate_series(1,$1::int) n`,
			[rows.length],
		);
		await client.query(
			`insert into experience(source_id,person_id,kind,unemployed,title,company,description,start_date,months)
			select n::text,n::text,r.kind,r.unemployed,r.title,r.company,r.description,date '2020-01-01',1
			from jsonb_array_elements($1::jsonb) with ordinality as v(item,n),
			lateral jsonb_to_record(v.item) as r(kind text,unemployed boolean,title text,company text,description text)`,
			[JSON.stringify(rows)],
		);
		const spec = await deriveStandard(client);
		if (spec.mode !== "model") throw new Error("经历验收需要配置抽取模型端点");
		await prepareDeriveRequests(client, spec);
		standard = spec[kind].standard;
		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	} finally {
		client.release();
	}
	const pending = await pool.query(
		"select 1 from derive_request where standard=$1 and result is null and not failed limit 1",
		[standard],
	);
	if (pending.rowCount) await solveCorpusQueue(kind, report);
	const answers = await pool.query<{ result: unknown }>(
		`select q.result from experience e left join derive_request q on q.standard=$1 and q.input_key=${inputKeySql} order by e.person_id::int`,
		[standard],
	);
	return answers.rows.map((r) => r.result);
}

export async function evaluateExtraction(rows: DeriveInput[], report: Report) {
	const answers = await experienceAnswers("extract", rows, [], report);
	return rows.map((row, index) => extractionOf(row, answers[index]));
}

/** 同一词在不同用例中的参考词不同，须按用例清空 review_word 独立入队评测。 */
export async function evaluateReview(cases: Question[][], report: Report) {
	await requireIsolatedCorpus();
	const results: unknown[][] = [];
	const identity = guideIdentity();
	for (const questions of cases) {
		await pool.query("delete from review_word");
		await collect(pool, identity, questions);
		if (questions.length) await solveCorpusQueue("review", report);
		const answers = new Map(
			(await judged(pool, identity)).map((row) => [row.word, row.judgment]),
		);
		results.push(questions.map((q) => answers.get(q.word)));
	}
	return results;
}
