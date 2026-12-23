import { corpusSolver } from "#/agents/corpus/solver";
import type { SeqPair } from "#/capabilities/corpus/align";
import { deriveStandard } from "#/capabilities/corpus/derive-standard";
import { type DeriveInput, extractionOf } from "#/capabilities/corpus/extract";
import { collect, judged, type Question } from "#/capabilities/corpus/judgment";
import type { Report } from "#/capabilities/corpus/report";
import { reviewVersion } from "#/capabilities/corpus/review-guide";
import { pool } from "#/platform/db";
import { withTransaction } from "#/platform/db/transaction";
import { ownerOf } from "./schema-name";

/** 验收不设时限：一批用例答完为止。 */
const NEVER = new AbortController().signal;

async function requireIsolatedCorpus() {
	const { rows } = await pool.query<{ schema: string }>(
		"select current_schema() as schema",
	);
	const schema = rows[0]?.schema ?? "";
	if (schema.endsWith("_catalog") || ownerOf(schema) !== process.pid)
		throw new Error("验收用例只能写入本进程的临时语料库");
}

/** 每次验收都重新问模型：先清掉临时库里已有的结论，同样的输入不复用上一次的回答。 */
export async function experienceAnswers(
	kind: "extract" | "align",
	rows: DeriveInput[],
	tree: SeqPair[],
	report: Report,
) {
	await requireIsolatedCorpus();
	const version = await withTransaction(async (client) => {
		await client.query(
			"delete from conclusion where kind in ('extract', 'align')",
		);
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
		return spec[kind].version;
	});
	await corpusSolver.derive(kind, report, NEVER);
	const answers = await pool.query<{ result: unknown }>(
		`select c.output as result from experience e
		 left join conclusion c on c.kind=$1 and c.fn_version=$2 and c.input_key=e.derive_input_key
		 order by e.person_id::int`,
		[kind, version],
	);
	return answers.rows.map((r) => r.result);
}

export async function evaluateExtraction(rows: DeriveInput[], report: Report) {
	const answers = await experienceAnswers("extract", rows, [], report);
	return rows.map((row, index) => extractionOf(row, answers[index]));
}

/** 同一词在不同用例中的参考词不同，须按用例清空队列与已有判定，独立入队评测。 */
export async function evaluateReview(cases: Question[][], report: Report) {
	await requireIsolatedCorpus();
	const results: unknown[][] = [];
	const version = reviewVersion();
	for (const questions of cases) {
		const words = [
			...new Set(
				questions.flatMap((q) => [q.word, ...q.near.map((one) => one.word)]),
			),
		];
		await withTransaction(async (client) => {
			await client.query("delete from review_word");
			await client.query("delete from conclusion where kind='review'");
			await client.query("delete from person");
			await client.query("delete from phrase");
			if (words.length === 0) return;
			// 领题走线上同一套分享资格核对：在临时验收库里把待测词挂成已脱敏技能边。
			await client.query("insert into person(person_id) values('eval-review')");
			await client.query(
				`insert into profile_source(id,person_id,source_kind,visibility,org_path,active,captured_day,name)
				 values('eval-review','eval-review','hris','org','',true,current_date,'验收样例')`,
			);
			const { rows } = await client.query<{ id: number }>(
				`insert into experience(source_id,person_id,kind,unemployed,title,company,description,start_date,months)
				 values('eval-review','eval-review','external',false,'','','',date '2020-01-01',1) returning id`,
			);
			const experienceId = rows[0]?.id;
			await client.query(
				"insert into phrase(text) select unnest($1::text[]) on conflict(text_key) do nothing",
				[words],
			);
			await client.query(
				`insert into experience_phrase(experience_id,route,phrase_id)
				 select $2,'skill',p.id from phrase p where p.text = any($1::text[])`,
				[words, experienceId],
			);
		});
		await collect(pool, version, questions);
		let after: number | null = 0;
		while (after !== null)
			after = (
				await corpusSolver.review(report, {
					after,
					signal: NEVER,
					limit: 100,
				})
			).last;
		const answers = new Map(
			(await judged(pool, version)).map((row) => [row.word, row.judgment]),
		);
		results.push(questions.map((q) => answers.get(q.word)));
	}
	return results;
}
