import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import type { DeriveRefresh } from "#/capabilities/corpus/derive";
import { answerChat, answerCorpusStep, seed, setup } from "./fixture";

const teardown = await setup({ corpusWriter: true });
after(teardown);
const { db, pool } = await import("#/platform/db");
const { derive, progress } = await import("#/capabilities/corpus/derive");
const { solveCorpusQueue } = await import("#/agents/corpus/solver");
const { SYSTEM: EXTRACT_SYSTEM } = await import(
	"#/capabilities/corpus/extract"
);
const { search } = await import("#/capabilities/search/search");
const { personDetail } = await import("#/capabilities/people/data");

beforeEach(async () => {
	await db.execute(
		sql`truncate person, phrase, sequence_catalog restart identity cascade`,
	);
});

async function runDerive(budgetMs = 10_000, refresh?: DeriveRefresh) {
	const { acquireCorpusSession } = await import("#/platform/db/corpus-session");
	const session = await acquireCorpusSession(true, "derive");
	assert.ok(session);
	try {
		return await derive(session, () => {}, {
			budgetMs,
			solve: solveCorpusQueue,
			refresh,
		});
	} finally {
		await session.release();
	}
}

function segment(description: string) {
	return {
		kind: "external" as const,
		title: "数据分析师",
		description,
		months: 12,
	};
}

async function states() {
	const { rows } = await pool.query<{
		extract_version: number | null;
		extract_prompt_hash: string | null;
		extract_content_hash: string | null;
		extract_failed: boolean;
		align_version: number | null;
		align_prompt_hash: string | null;
		align_failed: boolean;
		seq_inferred_l2: string;
	}>(
		`select extract_version, extract_prompt_hash, extract_content_hash, extract_failed,
		 align_version, align_prompt_hash, align_failed, seq_inferred_l2 from experience order by id`,
	);
	return rows;
}

function find() {
	return search(
		{
			conditions: [{ about: "experience", mode: "must", what: ["数据分析师"] }],
		},
		null,
	);
}

async function routes(personId: string) {
	return (
		await db.execute<{ route: string }>(sql`
		select distinct ep.route from experience_phrase ep
		join experience e on e.id = ep.experience_id
		where e.person_id = ${personId} order by ep.route`)
	).rows.map((r) => r.route);
}

test("抽取答不出记为未能作答、按原文检索，成功的空抽取不退回原文", async () => {
	await seed([
		{ personId: "E1", name: "合成抽取", segments: [segment("答不出样例")] },
		{ personId: "E2", name: "合成抽取", segments: [segment("空抽取样例")] },
	]);
	const restore = answerChat((_system, prompt) =>
		prompt.includes("答不出样例") ? { items: "invalid" } : { items: [] },
	);
	try {
		assert.deepEqual(await runDerive(), { done: 2, left: 0 });
	} finally {
		restore();
	}
	assert.ok(
		(await states()).every((r) => r.extract_version && r.align_version),
	);
	assert.deepEqual(
		(await states()).map((r) => [r.extract_failed, r.align_failed]),
		[
			[true, false],
			[false, false],
		],
	);
	assert.ok((await routes("E1")).includes("description"));
	assert.ok(!(await routes("E2")).includes("description"));
});

for (const [label, invalid] of [
	["回答形状无效", { seq: 9 }],
	["序列不在树上", { seq: "推荐（技术）" }],
	["序列只有一级", { seq: "技术" }],
] as const) {
	test(`对齐${label}记为未能作答，不推断序列，抽取结果照旧写入`, async () => {
		await db.execute(sql`insert into sequence_catalog values ('技术', '算法')`);
		await seed([
			{
				personId: "E1",
				name: "合成对齐",
				segments: [
					{
						kind: "internal",
						title: "工程师",
						seqL1: "技术",
						seqL2: "算法",
						months: 12,
					},
					segment(`${label}样例`),
				],
			},
		]);
		const restore = answerChat((system) =>
			system === EXTRACT_SYSTEM
				? { items: [{ text: "数据分析", depth: "做过" }] }
				: invalid,
		);
		try {
			assert.deepEqual(await runDerive(), { done: 2, left: 0 });
		} finally {
			restore();
		}
		assert.ok(
			(await states()).every((r) => r.extract_version && r.align_version),
		);
		assert.deepEqual(
			(await states()).map((r) => [r.extract_failed, r.align_failed]),
			[
				[false, false],
				[false, true],
			],
		);
		const { rows } = await db.execute<{ l1: string; l2: string }>(sql`
			select seq_inferred_l1 as l1, seq_inferred_l2 as l2
			from experience where kind = 'external'`);
		assert.deepEqual(rows, [{ l1: "", l2: "" }]);
		assert.ok((await routes("E1")).includes("skill"));
	});
}

test("失败段保持已完成，显式重试只重置失败的一项", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成重问", segments: [segment("抽取失败样例")] },
		{ personId: "E2", name: "合成重问", segments: [segment("对齐失败样例")] },
	]);
	let restore = answerChat((system, prompt) => {
		if (system === EXTRACT_SYSTEM)
			return prompt.includes("抽取失败") ? { bad: true } : { items: [] };
		return prompt.includes("对齐失败")
			? { bad: true }
			: { seq: "分析（技术）" };
	});
	try {
		assert.deepEqual(await runDerive(), { done: 2, left: 0 });
		assert.deepEqual(await runDerive(), { done: 0, left: 0 });
	} finally {
		restore();
	}
	assert.deepEqual(
		(await states()).map((r) => [r.extract_failed, r.align_failed]),
		[
			[true, false],
			[false, true],
		],
	);
	const next: string[] = [];
	restore = answerChat((system, prompt) => {
		const extract = system === EXTRACT_SYSTEM;
		next.push(
			`${extract ? "抽取" : "对齐"}:${prompt.includes("抽取失败") ? "甲" : "乙"}`,
		);
		return extract ? { items: [] } : { seq: "分析（技术）" };
	});
	try {
		assert.deepEqual(await runDerive(10_000, { retryFailed: true, limit: 1 }), {
			done: 1,
			left: 0,
		});
		assert.deepEqual(
			(await states()).map((r) => r.align_failed),
			[false, true],
		);
		assert.deepEqual(await runDerive(10_000, { retryFailed: true, limit: 1 }), {
			done: 1,
			left: 0,
		});
		assert.ok(
			(await states()).every((r) => !r.extract_failed && !r.align_failed),
		);
	} finally {
		restore();
	}
	assert.deepEqual(next, ["抽取:甲", "对齐:乙"]);
});

test("无模型模式仅登记短语索引，保留待刷新结果和原有推断，恢复模型后补齐两项", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成存量", segments: [segment("存量岗位说明")] },
	]);
	const restore = answerChat((system) =>
		system === EXTRACT_SYSTEM
			? { items: [{ text: "数据分析", depth: "做过" }] }
			: { seq: "分析（技术）" },
	);
	const model = process.env.EXTRACT_MODEL;
	try {
		assert.deepEqual(await runDerive(), { done: 1, left: 0 });
		const [prior] = await states();
		assert.ok(prior);
		await pool.query("update experience set extract_prompt_hash='旧提示词'");
		await pool.query("delete from derive_request");
		process.env.DERIVE_MODE = "external";
		process.env.DERIVE_TOKEN = "synthetic-derive-token";
		delete process.env.EXTRACT_MODEL;
		const refresh = { refreshExtract: true, limit: 1 };
		assert.deepEqual(await runDerive(10_000, refresh), { done: 0, left: 1 });
		assert.deepEqual(await runDerive(10_000, refresh), { done: 0, left: 1 });
		const [marked] = await states();
		assert.deepEqual(marked, {
			...prior,
			extract_version: null,
			extract_prompt_hash: "旧提示词",
		});
		assert.ok((await routes("E1")).includes("skill"));

		process.env.DERIVE_MODE = "model";
		await seed([
			{ personId: "E2", name: "合成增量", segments: [segment("新增岗位说明")] },
		]);
		assert.deepEqual(await progress(pool), {
			total: 2,
			done: 1,
			extractDone: 1,
			alignDone: null,
		});
		assert.deepEqual(await runDerive(), { done: 1, left: 0 });
		assert.deepEqual(await runDerive(), { done: 0, left: 0 });
		const [preserved, indexed] = await states();
		assert.deepEqual(preserved, marked);
		assert.ok(indexed?.extract_content_hash);
		assert.equal(indexed.extract_version, null);
		assert.equal(indexed.align_version, null);
		assert.ok((await routes("E2")).includes("description"));

		process.env.EXTRACT_MODEL = model;
		assert.deepEqual(await progress(pool), {
			total: 2,
			done: 0,
			extractDone: 0,
			alignDone: 1,
		});
		assert.deepEqual(await runDerive(), { done: 2, left: 0 });
		assert.ok(
			(await states()).every(
				(r) => r.extract_version === 1 && r.align_version === 1,
			),
		);
		assert.ok(!(await routes("E2")).includes("description"));
	} finally {
		delete process.env.DERIVE_MODE;
		delete process.env.DERIVE_TOKEN;
		process.env.EXTRACT_MODEL = model;
		restore();
	}
});

test("抽取任务中断时，已完成的对齐仍可单独生效", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成中断", segments: [segment("分析岗位说明")] },
	]);
	const restore = answerChat(() => ({ seq: "分析（技术）" }));
	const stopExtract = answerCorpusStep((_replies, kind) =>
		kind === "extract" ? "中断" : undefined,
	);
	try {
		await assert.rejects(runDerive(), /extract agent 未完成本批工具调用/);
		assert.equal((await states())[0]?.extract_version, null);
		assert.equal((await states())[0]?.seq_inferred_l2, "分析");
	} finally {
		stopExtract();
		restore();
	}
	const finishExtract = answerChat((system) => {
		assert.equal(system, EXTRACT_SYSTEM);
		return { items: [] };
	});
	try {
		assert.deepEqual(await runDerive(), { done: 1, left: 0 });
	} finally {
		finishExtract();
	}
	assert.equal((await states())[0]?.seq_inferred_l2, "分析");
});

test("旧提示词哈希在线共存，换模型与日常解析保持存量，按需逐项刷新", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成哈希甲", segments: [segment("第一段分析")] },
		{ personId: "E2", name: "合成哈希乙", segments: [segment("第二段分析")] },
	]);
	const restore = answerChat((system) =>
		system === EXTRACT_SYSTEM
			? { items: [{ text: "数据分析", depth: "做过" }] }
			: { seq: "分析（技术）" },
	);
	const original = process.env.EXTRACT_MODEL;
	try {
		assert.deepEqual(await runDerive(), { done: 2, left: 0 });
		const [current] = await states();
		assert.ok(current);
		await pool.query(
			"update experience set extract_prompt_hash=person_id, align_prompt_hash=person_id",
		);
		process.env.EXTRACT_MODEL = "synthetic-new-model";
		assert.deepEqual(await runDerive(), { done: 0, left: 0 });
		assert.deepEqual(
			(await states()).map((r) => r.extract_prompt_hash),
			["E1", "E2"],
		);
		assert.equal((await find()).total, 2);

		assert.deepEqual(
			await runDerive(10_000, { refreshExtract: true, limit: 1 }),
			{ done: 1, left: 0 },
		);
		assert.deepEqual(
			(await states()).map((r) => [r.extract_prompt_hash, r.align_prompt_hash]),
			[
				[current.extract_prompt_hash, "E1"],
				["E2", "E2"],
			],
		);
		assert.equal((await find()).total, 2);
		assert.deepEqual(
			await runDerive(10_000, { refreshAlign: true, limit: 1 }),
			{ done: 1, left: 0 },
		);
		assert.deepEqual(
			(await states()).map((r) => [r.extract_prompt_hash, r.align_prompt_hash]),
			[
				[current.extract_prompt_hash, current.align_prompt_hash],
				["E2", "E2"],
			],
		);
		assert.deepEqual(
			await runDerive(10_000, {
				refreshExtract: true,
				refreshAlign: true,
				limit: 1,
			}),
			{ done: 1, left: 0 },
		);
		assert.deepEqual(
			(await states()).map((r) => r.extract_content_hash),
			[current.extract_content_hash, current.extract_content_hash],
		);
	} finally {
		process.env.EXTRACT_MODEL = original;
		restore();
	}
});

test("序列目录变动只重新对齐，抽取元数据和短语行完全保留", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成目录", segments: [segment("岗位说明")] },
	]);
	let restore = answerChat((system) =>
		system === EXTRACT_SYSTEM
			? { items: [{ text: "数据分析", depth: "做过" }] }
			: { seq: "分析（技术）" },
	);
	try {
		assert.deepEqual(await runDerive(), { done: 1, left: 0 });
	} finally {
		restore();
	}
	const phrases = async () =>
		(
			await pool.query(
				"select xmin::text, * from experience_phrase order by route, phrase_id",
			)
		).rows;
	const edges = await phrases();
	const [before] = await states();
	await pool.query("update sequence_catalog set seq_l2='分析与洞察'");
	restore = answerChat((system) => {
		assert.notEqual(system, EXTRACT_SYSTEM);
		return { seq: "分析与洞察（技术）" };
	});
	try {
		assert.deepEqual(await runDerive(), { done: 1, left: 0 });
	} finally {
		restore();
	}
	const [after] = await states();
	assert.notEqual(after?.align_prompt_hash, before?.align_prompt_hash);
	assert.equal(after?.seq_inferred_l2, "分析与洞察");
	assert.equal(after?.extract_prompt_hash, before?.extract_prompt_hash);
	assert.equal(after?.extract_content_hash, before?.extract_content_hash);
	assert.deepEqual(await phrases(), edges);
	assert.equal((await find()).total, 1);
});

test("详情仅返回展示字段，记录身份与排序工作值留在服务端", async () => {
	await seed([
		{
			personId: "E1",
			name: "合成详情",
			curLevel: "P6",
			segments: [segment("详情边界样例")],
		},
	]);
	const detail = await personDetail("all", "E1");
	assert.ok(detail);
	assert.equal(detail.person.curLevel, "P6");
	assert.equal(detail.timeline[0]?.description, "详情边界样例");
	for (const field of ["curLevelRank", "curLevelBand", "educationRank"])
		assert.ok(!(field in detail.person));
	for (const field of [
		"personId",
		"contentKey",
		"extractPromptHash",
		"alignPromptHash",
		"unemployed",
	])
		assert.ok(!(field in (detail.timeline[0] ?? {})));
	assert.equal(await personDetail("all", "missing"), null);
});
