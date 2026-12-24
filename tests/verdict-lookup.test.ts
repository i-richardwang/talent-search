import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SegmentVerdict } from "#/kernel/search/verification";
import { RESULT_MAX } from "#/kernel/search/weights";
import type { DbExecutor } from "#/platform/db/snapshot";
import { judged, openSearch, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);

const { execute, verificationInputs } = listing(
	await import("#/capabilities/search/execute"),
);
const { readSegments, saveVerdicts } = await import(
	"#/capabilities/search/judged"
);
const { rubricVersion, SEGMENT_CONTENT, verdictKey, verdictKeySql } =
	await import("#/capabilities/search/verdict");
const { withCorpusSnapshot } = await import("#/platform/db/snapshot");
const { db, pool } = await import("#/platform/db");
const SEARCH = await openSearch();

const PEOPLE = ["VL-0", "VL-1", "VL-2"];

before(() =>
	seed(
		PEOPLE.map((personId, i) => ({
			personId,
			name: `合成${i}`,
			segments: [
				{ title: "研发", months: 12, description: `合成职责 ${i}，主导研发` },
			],
		})),
	),
);

const FIT: SegmentVerdict = {
	verdict: "fit",
	score: 90,
	quote: "主导研发",
	reason: "本人负责",
};
const UNFIT: SegmentVerdict = {
	verdict: "unfit",
	score: null,
	quote: null,
	reason: "只是挂名",
};

const contentOf = async (personId: string) => {
	const { rows } = await db.execute<{ content: string }>(sql`
		select ${SEGMENT_CONTENT} as content from experience e where e.person_id = ${personId}`);
	assert.ok(rows[0]);
	return rows[0].content;
};
const settle = async (
	criterion: string,
	personId: string,
	verdict: SegmentVerdict,
	overwrite = false,
) =>
	saveVerdicts(
		[{ ...verdict, criterion, content: await contentOf(personId) }],
		undefined,
		{ overwrite },
	);

/** 不靠字面召回，与靠字面召回：读结论走两条路，读到的要一样。 */
const RECALL = { 不靠字面: [], 靠字面: ["研发"] };
const specOf = (criterion: string, patterns: readonly string[]) => ({
	conditions: [judged("c", patterns, criterion)],
});

/** 核验看到的每个人的结论，以及过程中发出的查询。 */
async function known(
	criterion: string,
	patterns: readonly string[],
	people = PEOPLE,
	inspect: (
		store: DbExecutor,
		queries: SQL[],
	) => Promise<void> = async () => {},
) {
	const queries: SQL[] = [];
	const inputs = await withCorpusSnapshot({ chain: SEARCH }, async (store) => {
		const recorded: DbExecutor = Object.create(store, {
			execute: {
				value: (query: SQL) => {
					queries.push(query);
					return store.execute(query);
				},
			},
		});
		const inputs = await verificationInputs(
			recorded,
			specOf(criterion, patterns),
			{},
			{ personIds: people },
		);
		await inspect(store, queries);
		return inputs;
	});
	return {
		queries: queries.map(textOf),
		verdicts: Object.fromEntries(
			inputs.map(({ personId, claims }) => [
				personId,
				claims.flatMap((c) => c.segments.map((s) => s.result?.verdict ?? null)),
			]),
		),
	};
}
const dialect = new PgDialect();
const textOf = (query: SQL) => dialect.sqlToQuery(query).sql;
const readsConclusion = (text: string) => text.includes("conclusion v");
const readsByContent = (text: string) =>
	/extract_applied/.test(text) && !readsConclusion(text);

describe("结论的键", () => {
	test("判据指纹在前、内容指纹在后；数据库里算的和程序里算的是同一个", async () => {
		const [segment] = await db.transaction(async (tx) => {
			const { rows } = await tx.execute<{ id: number; key: string }>(sql`
				select e.id, ${verdictKeySql("键的样子")} as key
				from experience e where e.person_id = 'VL-0'`);
			const [read] = await readSegments(
				tx,
				rows.map((row) => row.id),
			);
			return [{ key: rows[0]?.key, content: read?.content ?? "" }];
		});
		assert.match(segment?.key ?? "", /^[0-9a-f]{64}:[0-9a-f]{32}$/);
		assert.equal(segment?.key, verdictKey("键的样子", segment?.content ?? ""));
		assert.match(rubricVersion(), /^assess-v6:/);
	});

	test("内容指纹随抽取版本、推断序列与路径外部门名变；相邻两项的字挪个位置不算一样", async () => {
		const fingerprint = async (
			applied: string | null,
			l1: string,
			l2: string,
			extra: {
				kind?: string;
				department?: string;
				departmentPath?: string;
			} = {},
		) =>
			(
				await db.execute<{ content: string }>(sql`
					select ${SEGMENT_CONTENT} as content from (values
						('原文'::text, ${applied}::text, ${l1}::text, ${l2}::text, ${extra.kind ?? "internal"}::text, ${extra.department ?? ""}::text, ${extra.departmentPath ?? ""}::text)
					) as e(content_key, extract_applied, seq_inferred_l1, seq_inferred_l2, kind, department, department_path)`)
			).rows[0]?.content;
		const all = await Promise.all([
			fingerprint(null, "", ""),
			fingerprint("v1", "", ""),
			fingerprint("v1", "技术", "算法"),
			fingerprint("v1", "技术算", "法"),
			fingerprint("v1技", "术", "算法"),
			fingerprint("v1", "技术", "算法", {
				department: "外卖组",
				departmentPath: "合成集团>业务中心",
			}),
		]);
		assert.equal(new Set(all).size, all.length);
		assert.equal(await fingerprint("", "", ""), all[0], "没抽取过与空着同义");
		assert.equal(
			await fingerprint("v1", "技术", "算法", {
				department: "外卖组",
				departmentPath: "合成集团>外卖组",
			}),
			all[2],
			"部门名已在路径里时指纹保持不变",
		);
		assert.equal(
			await fingerprint("v1", "技术", "算法", {
				department: "外卖组",
				departmentPath: "",
			}),
			all[2],
			"原先就没有路径时指纹保持不变",
		);
	});
});

describe("读已有的核验结论", () => {
	test("没有结论：两种召回都当还没核验；不靠字面的那条查过没有就不再翻经历", async () => {
		for (const patterns of Object.values(RECALL)) {
			const { verdicts, queries } = await known("没人核验过", patterns);
			assert.deepEqual(verdicts, {
				"VL-0": [null],
				"VL-1": [null],
				"VL-2": [null],
			});
			assert.equal(queries.filter(readsConclusion).length, 1);
			assert.equal(queries.filter(readsByContent).length, 0);
		}
	});

	test("有结论：两种召回读到的一样；别的判据、别的人的结论不串", async () => {
		await settle("有人核验过", "VL-0", FIT);
		await settle("有人核验过", "VL-1", UNFIT);
		await settle("有人核验过。", "VL-2", FIT);
		for (const patterns of Object.values(RECALL)) {
			const { verdicts } = await known("有人核验过", patterns);
			assert.deepEqual(verdicts, {
				"VL-0": ["fit"],
				"VL-1": ["unfit"],
				"VL-2": [null],
			});
			assert.deepEqual(
				(await known("有人核验过", patterns, ["VL-1"])).verdicts,
				{ "VL-1": ["unfit"] },
				"只看点名的人",
			);
			const at = async (view: "roster" | "excluded") =>
				(
					await execute(
						specOf("有人核验过", patterns),
						SEARCH,
						{},
						RESULT_MAX,
						view,
					)
				).results.map((r) => r.person.personId);
			assert.deepEqual(await at("roster"), ["VL-0"], "名单读到的也一样");
			assert.deepEqual(await at("excluded"), ["VL-1"]);
		}
	});

	test("重新核验：新结论覆盖旧的，两种召回之后读到的都是新的", async () => {
		await settle("重新核验过", "VL-0", FIT);
		await settle("重新核验过", "VL-0", UNFIT);
		for (const patterns of Object.values(RECALL))
			assert.deepEqual(
				(await known("重新核验过", patterns, ["VL-0"])).verdicts,
				{ "VL-0": ["fit"] },
				"没说要重来：先到的算数",
			);
		await settle("重新核验过", "VL-0", UNFIT, true);
		for (const patterns of Object.values(RECALL))
			assert.deepEqual(
				(await known("重新核验过", patterns, ["VL-0"])).verdicts,
				{ "VL-0": ["unfit"] },
			);
	});

	test("经历内容变了：旧结论不再算数，两种召回都要重新核验", async () => {
		await settle("内容会变", "VL-2", FIT);
		await pool.query(
			"update experience set seq_inferred_l1 = '合成序列' where person_id = 'VL-2'",
		);
		for (const patterns of Object.values(RECALL))
			assert.deepEqual((await known("内容会变", patterns, ["VL-2"])).verdicts, {
				"VL-2": [null],
			});
	});
});

test("结论多的时候两条路都走索引：按判据取走前缀索引，按段取逐键定位，行级安全下也一样", async () => {
	await settle("很多结论里的一条", "VL-0", FIT);
	await pool.query(
		`insert into conclusion (kind, fn_version, input_key, output)
		 select 'assess', $1, encode(sha256((g % 200)::text::bytea), 'hex') || ':' || md5(g::text),
			'{"verdict":"unfit","score":null,"quote":null,"reason":null}'
		 from generate_series(1, 20000) g`,
		[rubricVersion()],
	);
	await pool.query("analyze conclusion");
	const plans: Record<string, string> = {};
	for (const [name, patterns] of Object.entries(RECALL)) {
		const { verdicts } = await known(
			"很多结论里的一条",
			patterns,
			PEOPLE,
			async (store, queries) => {
				const query = queries.find((one) => readsConclusion(textOf(one)));
				assert.ok(query);
				const role = await store.execute(sql`select current_user as name`);
				assert.deepEqual(role.rows, [{ name: "talent_reader" }]);
				const { rows } = await store.execute<{ "QUERY PLAN": string }>(
					sql`explain (costs off) ${query}`,
				);
				plans[name] = rows.map((row) => row["QUERY PLAN"]).join("\n");
			},
		);
		assert.deepEqual(verdicts["VL-0"], ["fit"]);
	}
	assert.match(
		plans.不靠字面 ?? "",
		/using conclusion_assess_prefix on conclusion[\s\S]*Index Cond: .*fn_version.*input_key ~>=~ .*input_key ~<~ /,
	);
	assert.match(
		plans.靠字面 ?? "",
		/using conclusion_\w+ on conclusion[\s\S]*Index Cond: .*input_key = w\.key/,
	);
	for (const plan of Object.values(plans))
		assert.doesNotMatch(plan, /Seq Scan on conclusion/);
});
