import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import type { DeriveRefresh } from "#/capabilities/corpus/derive";
import { claim } from "./conditions";
import { answerChat, answerCorpusStep, OUTAGE, seed, setup } from "./fixture";
import { listing } from "./listing";

const teardown = await setup();
after(teardown);
const { db, pool } = await import("#/platform/db");
const { derive, progress } = await import("#/capabilities/corpus/derive");
const { corpusSolver } = await import("#/agents/corpus/solver");
const { SYSTEM: EXTRACT_SYSTEM } = await import(
	"#/capabilities/corpus/extract"
);
const { findPhrases, search } = listing(
	await import("#/capabilities/search/search"),
);
const { personDetail } = await import("#/capabilities/people/data");

beforeEach(async () => {
	await db.execute(
		sql`truncate person, phrase, sequence_catalog, conclusion restart identity cascade`,
	);
});

function runDerive(budgetMs = 10_000, refresh?: DeriveRefresh) {
	const { signal } = new AbortController();
	return derive(() => {}, { signal, budgetMs, solve: corpusSolver, refresh });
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
		extract_applied: string | null;
		align_applied: string | null;
		seq_inferred_l2: string;
	}>(
		"select extract_applied, align_applied, seq_inferred_l2 from experience order by id",
	);
	return rows;
}

/** 每段经历的抽取、对齐是不是落在一条未能作答的结论上。 */
async function unable() {
	return (await states()).map((r) => [
		r.extract_applied?.endsWith("!") ?? false,
		r.align_applied?.endsWith("!") ?? false,
	]);
}

/** 把现有结论和水位都改记到一版旧提示词名下，模拟提示词润色之前解析的存量。 */
async function agePrompts() {
	const old = "regexp_replace(%s, '[^:!]+(!?)$', '旧提示词\\1')";
	for (const column of ["extract_applied", "align_applied"])
		await pool.query(
			`update experience set ${column} = ${old.replace("%s", column)}`,
		);
	await pool.query(
		`update conclusion set fn_version = ${old.replace("%s", "fn_version")}
		 where kind in ('extract', 'align')`,
	);
}

function find() {
	return search(
		{
			conditions: [claim("数据分析师")],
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

test("抽取答不出记为未能作答；答不出与空抽取都照样搜得到登记与原文", async () => {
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
		(await states()).every((r) => r.extract_applied && r.align_applied),
	);
	assert.deepEqual(await unable(), [
		[true, false],
		[false, false],
	]);
	assert.deepEqual(await routes("E1"), ["title"]);
	assert.deepEqual(await routes("E2"), ["title"]);
	const found = await findPhrases("all", ["答不出样例", "空抽取样例"]);
	assert.deepEqual(
		found.map((one) => "people" in one && one.descriptionPeople),
		[1, 1],
	);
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
			(await states()).every((r) => r.extract_applied && r.align_applied),
		);
		assert.deepEqual(await unable(), [
			[false, false],
			[false, true],
		]);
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
	assert.deepEqual(await unable(), [
		[true, false],
		[false, true],
	]);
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
		assert.deepEqual(await unable(), [
			[false, false],
			[false, true],
		]);
		assert.deepEqual(await runDerive(10_000, { retryFailed: true, limit: 1 }), {
			done: 1,
			left: 0,
		});
		assert.deepEqual(await unable(), [
			[false, false],
			[false, false],
		]);
	} finally {
		restore();
	}
	assert.deepEqual(next, ["抽取:甲", "对齐:乙"]);
});

test("无模型模式给新经历记下不抽技能的水位，待刷新的经历保留原有结果和推断，恢复模型后补齐两项", async () => {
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
		await agePrompts();
		const [prior] = await states();
		assert.ok(prior);
		process.env.DERIVE_MODE = "external";
		process.env.DERIVE_TOKEN = "synthetic-derive-token";
		delete process.env.EXTRACT_MODEL;
		const refresh = { refreshExtract: true, limit: 1 };
		assert.deepEqual(await runDerive(10_000, refresh), { done: 0, left: 1 });
		assert.deepEqual(await runDerive(10_000, refresh), { done: 0, left: 1 });
		const [marked] = await states();
		assert.deepEqual(marked, { ...prior, extract_applied: "stale" });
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
		assert.equal(indexed?.extract_applied, "text");
		assert.equal(indexed?.align_applied, null);
		assert.ok((await routes("E1")).includes("skill"));
		assert.deepEqual(await routes("E2"), ["title"]);

		process.env.EXTRACT_MODEL = model;
		assert.deepEqual(await progress(pool), {
			total: 2,
			done: 0,
			extractDone: 0,
			alignDone: 1,
		});
		assert.deepEqual(await runDerive(), { done: 2, left: 0 });
		const settled = await states();
		assert.ok(
			settled.every(
				(r) =>
					r.extract_applied === settled[1]?.extract_applied &&
					r.extract_applied?.startsWith("extract-v1:") &&
					!r.extract_applied.includes("旧提示词"),
			),
		);
		assert.ok(settled.every((r) => r.align_applied?.startsWith("align-v1:")));
		assert.deepEqual(await routes("E2"), ["skill", "title"]);
	} finally {
		delete process.env.DERIVE_MODE;
		delete process.env.DERIVE_TOKEN;
		process.env.EXTRACT_MODEL = model;
		restore();
	}
});

test("同样的岗位、公司和描述只问模型一次，后来的人写了同一段不再问", async () => {
	const same = () => [segment("一模一样的岗位说明")];
	await seed(
		["E1", "E2", "E3"].map((personId) => ({
			personId,
			name: "合成重复",
			segments: same(),
		})),
	);
	let asked = 0;
	const restore = answerChat(() => {
		asked++;
		return { items: [{ text: "数据分析", depth: "做过" }] };
	});
	try {
		assert.deepEqual(await runDerive(), { done: 3, left: 0 });
		assert.equal(asked, 1);
		await seed([{ personId: "E4", name: "合成重复", segments: same() }]);
		assert.deepEqual(await runDerive(), { done: 1, left: 0 });
		assert.equal(asked, 1);
	} finally {
		restore();
	}
	for (const person of ["E1", "E2", "E3", "E4"])
		assert.ok((await routes(person)).includes("skill"));
	const { rows } = await pool.query<{ model: string; n: number }>(
		"select model, count(*)::int as n from conclusion where kind = 'extract' group by model",
	);
	assert.deepEqual(rows, [{ model: process.env.EXTRACT_MODEL, n: 1 }]);
});

test("抽取的模型端点出故障时，已经答完的对齐仍然单独生效，故障报出来", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成中断", segments: [segment("分析岗位说明")] },
	]);
	const restore = answerChat(() => ({ seq: "分析（技术）" }));
	const stopExtract = answerCorpusStep(({ kind }) =>
		kind === "extract" ? OUTAGE : undefined,
	);
	try {
		await assert.rejects(runDerive());
		const [state] = await states();
		assert.equal(state?.extract_applied, null);
		assert.equal(state?.seq_inferred_l2, "分析");
		assert.equal(
			(await pool.query("select from conclusion where kind = 'extract'"))
				.rowCount,
			0,
			"端点故障不记成未能作答",
		);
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

test("润色提示词、换模型和日常解析都不动存量，点名刷新才逐项换成新结论", async () => {
	await pool.query("insert into sequence_catalog values ('技术', '分析')");
	await seed([
		{ personId: "E1", name: "合成哈希甲", segments: [segment("第一段分析")] },
		{ personId: "E2", name: "合成哈希乙", segments: [segment("第二段分析")] },
	]);
	const asked: string[] = [];
	const restore = answerChat((system) => {
		asked.push(system === EXTRACT_SYSTEM ? "抽取" : "对齐");
		return system === EXTRACT_SYSTEM
			? { items: [{ text: "数据分析", depth: "做过" }] }
			: { seq: "分析（技术）" };
	});
	const original = process.env.EXTRACT_MODEL;
	try {
		assert.deepEqual(await runDerive(), { done: 2, left: 0 });
		const [current] = await states();
		assert.ok(current?.extract_applied && current.align_applied);
		await agePrompts();
		const [old] = await states();
		assert.ok(old);
		assert.notEqual(old.extract_applied, current.extract_applied);
		assert.notEqual(old.align_applied, current.align_applied);
		process.env.EXTRACT_MODEL = "synthetic-new-model";
		asked.length = 0;
		assert.deepEqual(await runDerive(), { done: 0, left: 0 });
		assert.deepEqual(asked, []);
		assert.deepEqual(await states(), [old, old]);
		assert.equal((await find()).total, 2);

		const applied = async () =>
			(await states()).map((r) => [r.extract_applied, r.align_applied]);
		assert.deepEqual(
			await runDerive(10_000, { refreshExtract: true, limit: 1 }),
			{ done: 1, left: 0 },
		);
		assert.deepEqual(asked, ["抽取"]);
		assert.deepEqual(await applied(), [
			[current.extract_applied, old.align_applied],
			[old.extract_applied, old.align_applied],
		]);
		assert.deepEqual(
			(
				await pool.query(
					"select model from conclusion where kind = 'extract' and fn_version = $1",
					[current.extract_applied],
				)
			).rows,
			[{ model: "synthetic-new-model" }],
			"新结论记的是现在的模型",
		);
		assert.equal((await find()).total, 2);
		assert.deepEqual(
			await runDerive(10_000, { refreshAlign: true, limit: 1 }),
			{ done: 1, left: 0 },
		);
		assert.deepEqual(await applied(), [
			[current.extract_applied, current.align_applied],
			[old.extract_applied, old.align_applied],
		]);
		assert.deepEqual(
			await runDerive(10_000, {
				refreshExtract: true,
				refreshAlign: true,
				limit: 1,
			}),
			{ done: 1, left: 0 },
		);
		assert.deepEqual(await applied(), [
			[current.extract_applied, current.align_applied],
			[current.extract_applied, current.align_applied],
		]);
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
	assert.notEqual(after?.align_applied, before?.align_applied);
	assert.equal(after?.seq_inferred_l2, "分析与洞察");
	assert.equal(after?.extract_applied, before?.extract_applied);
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
		"deriveInputKey",
		"extractApplied",
		"alignApplied",
		"unemployed",
	])
		assert.ok(!(field in (detail.timeline[0] ?? {})));
	assert.equal(await personDetail("all", "missing"), null);
});
