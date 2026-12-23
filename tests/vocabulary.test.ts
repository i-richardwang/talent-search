import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import type { Rejudge } from "#/kernel/task";
import { answerChat, askedWord, seed, setup } from "./fixture";

const teardown = await setup();
after(teardown);

const { reviewVersion, GUIDE } = await import(
	"#/capabilities/corpus/review-guide"
);
const { read, sendBack } = await import("#/capabilities/corpus/vocabulary");
const { openWords, submitPlacement, submitPlacementIn } = await import(
	"#/capabilities/corpus/judgment"
);
const { review } = await import("#/capabilities/corpus/review");
const { corpusSolver } = await import("#/agents/corpus/solver");
const { pool } = await import("#/platform/db");
const { reviewJudge } = await import("#/capabilities/corpus/review-judge");

const JUDGED = new Date("2026-08-09T00:00:00Z");

async function client() {
	return pool.connect();
}

type SeedRow = [
	word: string,
	canonical: string,
	reviewedAt: Date,
	parent?: string,
	excluded?: boolean,
];

async function seedTable(rows: SeedRow[]) {
	const connection = await client();
	try {
		await connection.query("delete from review_word");
		await connection.query("delete from conclusion where kind = 'review'");
		await connection.query("delete from term");
		for (const [word, canonical, reviewedAt, parent, excluded] of rows)
			await connection.query(
				`insert into term (word, canonical, parent, excluded, reviewed_at)
				 values ($1, $2, $3, $4, $5)`,
				[word, canonical, parent ?? null, excluded ?? false, reviewedAt],
			);
	} finally {
		connection.release();
	}
}

async function runReview(
	rejudge: Rejudge | null = null,
	budgetMs = 60_000,
	signal = new AbortController().signal,
): Promise<string[]> {
	const said: string[] = [];
	const judge = reviewJudge();
	assert.notEqual(judge, "off");
	await review((line: string) => said.push(line), {
		budgetMs,
		judge: judge as "model" | "external",
		rejudge,
		signal,
		solve: corpusSolver,
	});
	return said;
}

function solveOnce(report: (line: string) => void = () => {}) {
	return corpusSolver.review(report, {
		after: 0,
		signal: AbortSignal.timeout(60_000),
		limit: 40,
	});
}

async function openWord(word: string) {
	const connection = await client();
	try {
		return (await openWords(connection, reviewVersion())).find(
			(one) => one.word === word,
		);
	} finally {
		connection.release();
	}
}

async function openList(): Promise<string[]> {
	const connection = await client();
	try {
		return (await openWords(connection, reviewVersion()))
			.map((one) => one.word)
			.sort();
	} finally {
		connection.release();
	}
}

function submitWord(id: number, judge: string, judgment: unknown) {
	return submitPlacement(id, reviewVersion(), judge, judgment);
}

// 和产品里的退回重判一样：词退回待判，它原来的判定一起作废。
async function unjudge(word: string) {
	await pool.query(
		"update term set reviewed_at = null, alias_sent_back = word <> canonical where word = $1",
		[word],
	);
	await pool.query(
		"delete from conclusion where kind = 'review' and output ->> 'word' = $1",
		[word],
	);
}

async function unjudged(): Promise<string[]> {
	const { rows } = await pool.query<{ word: string }>(
		"select word from term where reviewed_at is null order by word",
	);
	return rows.map((row) => row.word);
}

async function peopleByWord(): Promise<[string, number][]> {
	const connection = await client();
	try {
		const { rows } = await connection.query<{ word: string; people: string }>(
			`select p.text as word, count(distinct e.person_id) as people
			 from experience_phrase ep
			 join phrase p on p.id = ep.phrase_id
			 join experience e on e.id = ep.experience_id
			 where ep.route = 'skill' group by p.text order by p.text`,
		);
		return rows.map((row) => [row.word, Number(row.people)]);
	} finally {
		connection.release();
	}
}

describe("读表", () => {
	test("行变成决定，归属跟着标准词", async () => {
		await seedTable([
			["数据分析", "数据分析", JUDGED],
			["销售数据分析", "销售数据分析", JUDGED, "数据分析"],
			["销售数据的分析", "销售数据分析", JUDGED],
			["策略会", "策略会", JUDGED, undefined, true],
		]);
		const connection = await client();
		try {
			const table = await read(connection);
			assert.equal(table.get("策略会")?.excluded, true);
			assert.equal(table.get("数据分析")?.excluded, false);
			assert.equal(table.get("销售数据的分析")?.canonical, "销售数据分析");
			assert.equal(table.get("销售数据的分析")?.parent, null);
			assert.equal(table.get("销售数据分析")?.parent, "数据分析");
			assert.deepEqual(table.get("数据分析")?.reviewedAt, JUDGED);
		} finally {
			connection.release();
		}
	});

	test("别名的标准词又是别名时抛错", async () => {
		await seedTable([
			["个性化推荐", "推荐算法", JUDGED],
			["推荐算法", "推荐系统", JUDGED],
			["推荐系统", "推荐系统", JUDGED],
		]);
		const connection = await client();
		try {
			await assert.rejects(
				() => read(connection),
				/个性化推荐 的标准词自己又是别名/,
			);
		} finally {
			connection.release();
		}
	});

	test("归属指向别名时抛错", async () => {
		await seedTable([
			["数据分析", "数据分析", JUDGED],
			["数据分析能力", "数据分析", JUDGED],
			["销售数据分析", "销售数据分析", JUDGED, "数据分析能力"],
		]);
		const connection = await client();
		try {
			await assert.rejects(
				() => read(connection),
				/销售数据分析 归属于一个别名/,
			);
		} finally {
			connection.release();
		}
	});

	test("有词归属于不是能力的词时抛错", async () => {
		await seedTable([
			["策略会", "策略会", JUDGED, undefined, true],
			["季度策略会", "季度策略会", JUDGED, "策略会"],
		]);
		const connection = await client();
		try {
			await assert.rejects(
				() => read(connection),
				/季度策略会 对到或归属于一个不是能力的词/,
			);
		} finally {
			connection.release();
		}
	});

	test("归属成环时抛错", async () => {
		// 外键要求目标行先存在，先插入两行再通过 UPDATE 构造环。
		await seedTable([
			["甲", "甲", JUDGED],
			["乙", "乙", JUDGED, "甲"],
		]);
		const connection = await client();
		try {
			await connection.query("update term set parent = '乙' where word = '甲'");
			await assert.rejects(() => read(connection), /的归属成环/);
		} finally {
			connection.release();
		}
	});
});

function answerByWord(answers: Record<string, unknown>, asked: string[]) {
	return answerChat((system, prompt, request) => {
		assert.deepEqual(
			(request.tools as { function: { name: string } }[])
				.map((t) => t.function.name)
				.sort(),
			["submit_review"],
		);
		assert.equal(system, GUIDE);
		asked.push(prompt);
		return answers[askedWord(prompt)] ?? { why: "", kind: "", target: "" };
	});
}

describe("整轮整理", () => {
	before(async () => {
		await seedTable([
			["Py", "Python", JUDGED],
			["Python", "Python", JUDGED],
		]);
		await seed(
			[
				["团队管理"],
				["团队管理工作"],
				["团队管理", "团队管理工作", "Python"],
				["团队管理", "团队管理工作", "Python"],
				["团队管理", "团队管理工作", "Java"],
			].map((skills, index) => ({
				personId: `u${index + 1}`,
				name: `人${index + 1}`,
				segments: [{ kind: "external", months: 12, extracted: { skills } }],
			})),
		);
	});

	test("只问没判过的词，只有一个人写的也问；结论写回表，人身上的词不动", async () => {
		const asked: string[] = [];
		const restore = answerByWord(
			{
				Java: { why: "一门编程语言", kind: "自成一项", target: "" },
				团队管理: { why: "管理的一种", kind: "属于", target: "管理" },
				团队管理工作: { why: "同义", kind: "同一件事", target: "团队管理" },
			},
			asked,
		);
		const said = await runReview();
		restore();

		assert.deepEqual(
			asked.map((prompt) => prompt.split("\n")[0]).sort(),
			[
				"要判的词：Java（1 人）",
				"要判的词：团队管理（4 人）",
				"要判的词：团队管理工作（4 人）",
			].sort(),
		);
		assert.ok(
			asked.includes(
				"要判的词：团队管理工作（4 人）\n参考词：\n团队管理（4 人）\nPython（2 人）\nJava（1 人）",
			),
			asked.join("\n---\n"),
		);
		assert.match(said.join("\n"), /团队管理工作 → 团队管理/);
		assert.match(said.join("\n"), /团队管理 属于 管理/);
		assert.match(
			said.join("\n"),
			/同一件事 1 个，属于 1 个，自成一项 1 个，不是能力 0 个/,
		);

		const later = await client();
		try {
			const table = await read(later);
			assert.equal(table.get("团队管理工作")?.canonical, "团队管理");
			assert.equal(table.get("团队管理")?.canonical, "团队管理");
			assert.equal(table.get("团队管理")?.parent, "管理");
			assert.equal(table.get("管理")?.canonical, "管理");
			assert.equal(table.get("管理")?.reviewedAt, null);
			assert.ok(table.get("团队管理")?.reviewedAt);
			assert.equal(table.get("Java")?.canonical, "Java");
			assert.equal(table.get("Java")?.parent, null);
			assert.equal(table.get("Py")?.canonical, "Python");
			assert.deepEqual(await openWords(later, reviewVersion()), []);
		} finally {
			later.release();
		}
		assert.deepEqual(await peopleByWord(), [
			["Java", 1],
			["Python", 2],
			["团队管理", 4],
			["团队管理工作", 4],
		]);
	});

	test("模型答不成判断的词留到下一轮，不记时间", async () => {
		await unjudge("Java");
		const asked: string[] = [];
		const restore = answerByWord({}, asked);
		const said = await runReview();
		restore();

		assert.deepEqual(asked.map((prompt) => prompt.split("\n")[0]).sort(), [
			"要判的词：Java（1 人）",
			"要判的词：Java（1 人）",
			"要判的词：管理（5 人）",
			"要判的词：管理（5 人）",
		]);
		assert.match(said.join("\n"), /2 个词没能得到合格的判定，留到下一轮/);
		assert.deepEqual(await openList(), ["Java", "管理"]);
		assert.deepEqual(await unjudged(), ["Java", "管理"]);
	});
});

describe("判定交给外部", () => {
	const AGENT = "agent:hr-bot";
	let restoreEnv: () => void;

	before(async () => {
		const before = process.env.REVIEW_JUDGE;
		process.env.REVIEW_JUDGE = "external";
		restoreEnv = () => {
			if (before === undefined) delete process.env.REVIEW_JUDGE;
			else process.env.REVIEW_JUDGE = before;
		};
		await seedTable([]);
		await seed(
			[
				["线上销售数据分析"],
				["线上销售数据分析", "线下销售数据分析"],
				["线上销售数据分析", "线下销售数据分析"],
			].map((skills, index) => ({
				personId: `d${index + 1}`,
				name: `数${index + 1}`,
				segments: [{ kind: "external", months: 12, extracted: { skills } }],
			})),
		);
	});

	after(() => restoreEnv());

	test("只收集，不问模型", async () => {
		const asked: string[] = [];
		const restore = answerChat((_system, prompt) => {
			asked.push(prompt);
			return { why: "", kind: "自成一项", target: "" };
		});
		const said = await runReview();
		restore();

		assert.deepEqual(asked, []);
		assert.match(said.join("\n"), /判定由外部完成，队列里还有 6 个词等着判/);
		assert.deepEqual(
			await openList(),
			[
				"Java",
				"Python",
				"团队管理",
				"团队管理工作",
				"线上销售数据分析",
				"线下销售数据分析",
			].sort(),
		);
		const word = await openWord("线上销售数据分析");
		assert.ok(word, "「线上销售数据分析」该在队列里");
		assert.equal(word.people, 3);
		// 参考词只取字面相近或写在同一段经历里的词，毫不相干的词不凑数。
		assert.deepEqual(word.near, [{ word: "线下销售数据分析", people: 2 }]);
	});

	test("先到先得：第二份判定不算，不存在的词分开说", async () => {
		const word = await openWord("线上销售数据分析");
		assert.ok(word);
		const judgment = { why: "兄弟", kind: "属于", target: "销售数据分析" };
		assert.equal(await submitWord(word.id, AGENT, judgment), "accepted");
		assert.equal(await submitWord(word.id, "agent:another", judgment), "taken");
		assert.equal(await submitWord(10_000_000, AGENT, judgment), "missing");
		assert.equal(await openWord("线上销售数据分析"), undefined);
	});

	test("下一轮让外部的判定生效：兄弟各自留在人身上，共同的更宽的词落成一行", async () => {
		const word = await openWord("线下销售数据分析");
		assert.ok(word);
		assert.equal(
			await submitWord(word.id, AGENT, {
				why: "兄弟",
				kind: "属于",
				target: "销售数据分析",
			}),
			"accepted",
		);
		const said = await runReview();
		assert.match(said.join("\n"), /生效 2 个词的判定（agent:hr-bot 2 个）/);
		assert.match(said.join("\n"), /线下销售数据分析 属于 销售数据分析/);

		const connection = await client();
		try {
			const table = await read(connection);
			assert.equal(
				table.get("线下销售数据分析")?.canonical,
				"线下销售数据分析",
			);
			assert.equal(table.get("线下销售数据分析")?.parent, "销售数据分析");
			assert.equal(table.get("线上销售数据分析")?.parent, "销售数据分析");
			assert.equal(table.get("销售数据分析")?.canonical, "销售数据分析");
		} finally {
			connection.release();
		}
		assert.deepEqual(await peopleByWord(), [
			["Java", 1],
			["Python", 2],
			["团队管理", 4],
			["团队管理工作", 4],
			["线上销售数据分析", 3],
			["线下销售数据分析", 2],
		]);
	});

	test("不合指南的判定当场退回，那个词还在队列里等人判", async () => {
		const word = await openWord("Java");
		assert.ok(word);
		assert.equal(
			await submitWord(word.id, AGENT, {
				why: "…",
				kind: "同一件事",
				target: "外人",
			}),
			"invalid",
		);
		assert.ok(await openWord("Java"));
	});

	test("生效时才发现不成立的判定连结论一起作废，那个词不记时间，下一轮重新问", async () => {
		const { collect } = await import("#/capabilities/corpus/judgment");
		await pool.query("delete from review_word where word = 'Java'");
		await collect(pool, reviewVersion(), [
			{
				word: "Java",
				people: 1,
				writers: 1,
				near: [{ word: "Python", people: 2 }],
			},
		]);
		const word = await openWord("Java");
		assert.ok(word);
		assert.equal(
			await submitWord(word.id, AGENT, {
				why: "…",
				kind: "属于",
				target: "Python",
			}),
			"accepted",
		);
		// 交回之后、生效之前，它要归属的那个词被判成了不是能力。
		await pool.query(
			`insert into term (word, canonical, excluded, reviewed_at)
			 values ('Python', 'Python', true, now())`,
		);
		const said = await runReview();
		assert.match(said.join("\n"), /不成判断 1 个/);
		const connection = await client();
		try {
			assert.equal((await read(connection)).has("Java"), false);
		} finally {
			connection.release();
		}
		assert.equal(
			(
				await pool.query(
					"select from conclusion where kind = 'review' and output ->> 'word' = 'Java'",
				)
			).rowCount,
			0,
		);
		assert.ok(await openWord("Java"), "「Java」该重新进队列");
		await pool.query("delete from term where word = 'Python'");
		await pool.query("delete from review_word where word = 'Java'");
		await runReview();
	});

	test("队列里的行等到有人判，收了多久都在", async () => {
		const connection = await client();
		try {
			await connection.query("delete from review_word");
			await connection.query(
				`insert into review_word (fn_version, word, people, writers, near, collected_at)
				 values ($1, 'Python', 2, 2, '[{"word":"Java","people":1}]'::jsonb,
				         now() - interval '30 days')`,
				[reviewVersion()],
			);
		} finally {
			connection.release();
		}
		await runReview();
		const kept = await openWord("Python");
		assert.ok(kept, "收了一个月、当下仍满足分享资格的词还在队列里");
		assert.ok(
			Date.now() - kept.collectedAt.getTime() > 20 * 86_400_000,
			"原样留着，不是删了重收",
		);
		await pool.query("delete from review_word where word = 'Python'");
		await runReview();
	});

	test("判定方起的名字也要判一次，人数按它下面的人算", async () => {
		const word = await openWord("销售数据分析");
		assert.ok(word, "「销售数据分析」该进队列");
		assert.equal(word.people, 3);
		assert.deepEqual(
			word.near
				.filter((one) => one.word.includes("销售数据分析"))
				.map((one) => [one.word, one.people])
				.sort(),
			[
				["线上销售数据分析", 3],
				["线下销售数据分析", 2],
			].sort(),
		);
		assert.equal(await openWord("线上销售数据分析"), undefined);
		assert.equal(await openWord("线下销售数据分析"), undefined);
	});

	test("判定方起的名字没人写，并进来的写法有人写：用有人写的当名字，人身上的词不动", async () => {
		const connection = await client();
		try {
			await connection.query("delete from review_word");
			const { rows } = await connection.query<{ id: number }>(
				`insert into review_word (fn_version, word, people, writers, near)
				 values ($1, '线上销售数据分析', 3, 3, '[{"word":"销售数据分析","people":5}]'::jsonb)
				 returning id`,
				[reviewVersion()],
			);
			assert.equal(
				await submitWord(rows[0]?.id as number, AGENT, {
					why: "同一件事",
					kind: "同一件事",
					target: "销售数据分析",
				}),
				"accepted",
			);
		} finally {
			connection.release();
		}
		const said = await runReview();
		assert.match(said.join("\n"), /线上销售数据分析 → 销售数据分析/);
		assert.match(said.join("\n"), /销售数据分析 改叫 线上销售数据分析/);
		const later = await client();
		try {
			const table = await read(later);
			assert.equal(table.get("销售数据分析")?.canonical, "线上销售数据分析");
			assert.equal(
				table.get("线上销售数据分析")?.canonical,
				"线上销售数据分析",
			);
			assert.equal(table.get("线下销售数据分析")?.parent, "线上销售数据分析");
		} finally {
			later.release();
		}
		assert.deepEqual(await peopleByWord(), [
			["Java", 1],
			["Python", 2],
			["团队管理", 4],
			["团队管理工作", 4],
			["线上销售数据分析", 3],
			["线下销售数据分析", 2],
		]);
	});

	test("别名退回重判，这一次判开就拆出来", async () => {
		await pool.query("delete from review_word");
		// 同一个问题的判定按内容复用；这里要重新问一遍，先像退回重判那样作废旧判定。
		await pool.query(
			"delete from conclusion where kind = 'review' and output ->> 'word' = '线下销售数据分析'",
		);
		const { rows } = await pool.query<{ id: number }>(
			`insert into review_word (fn_version, word, people, writers, near)
			 values ($1, '线下销售数据分析', 2, 2, '[{"word":"线上销售数据分析","people":3}]'::jsonb)
			 returning id`,
			[reviewVersion()],
		);
		assert.equal(
			await submitWord(rows[0]?.id as number, AGENT, {
				why: "同一件事",
				kind: "同一件事",
				target: "线上销售数据分析",
			}),
			"accepted",
		);
		await runReview();
		await unjudge("线下销售数据分析");
		await runReview();

		const word = await openWord("线下销售数据分析");
		assert.ok(word, "别名「线下销售数据分析」该进队列");
		assert.equal(word.people, 2);
		assert.deepEqual(
			word.near.find((one) => one.word === "线上销售数据分析"),
			{ word: "线上销售数据分析", people: 3 },
		);
		assert.equal(
			await submitWord(word.id, AGENT, {
				why: "线下和线上是两批人",
				kind: "自成一项",
				target: "",
			}),
			"accepted",
		);
		await runReview();

		const settled = await client();
		try {
			const table = await read(settled);
			assert.equal(
				table.get("线下销售数据分析")?.canonical,
				"线下销售数据分析",
			);
			assert.equal(table.get("线下销售数据分析")?.parent, null);
		} finally {
			settled.release();
		}
	});

	test("判成不是能力的词写进词表，人身上的词不动，也不作别的词的参考词", async () => {
		const word = await openWord("Java");
		assert.ok(word);
		assert.equal(
			await submitWord(word.id, AGENT, {
				why: "看不出说的是什么",
				kind: "不是能力",
				target: "",
			}),
			"accepted",
		);
		const said = await runReview();
		assert.match(said.join("\n"), /Java 不是能力/);
		const connection = await client();
		try {
			const table = await read(connection);
			assert.deepEqual(
				{ ...table.get("Java"), reviewedAt: undefined },
				{
					canonical: "Java",
					aliasSentBack: false,
					coined: false,
					excluded: true,
					parent: null,
					reviewedAt: undefined,
				},
			);
		} finally {
			connection.release();
		}
		assert.deepEqual(
			(await peopleByWord()).find(([word]) => word === "Java"),
			["Java", 1],
		);

		await pool.query("delete from review_word");
		await runReview();
		const python = await openWord("Python");
		assert.ok(python, "「Python」该进队列");
		assert.equal(
			python.near.some((one) => one.word === "Java"),
			false,
		);
		assert.ok(python.near.length > 0);
	});

	test("不是能力的词退回重判，可以判回来", async () => {
		const said = await runReview({
			branch: false,
			scope: "term",
			word: "Java",
		});
		assert.match(said.join("\n"), /「Java」退回重新判定，共 1 个词/);
		const word = await openWord("Java");
		assert.ok(word, "「Java」该进队列");
		assert.equal(
			await submitWord(word.id, AGENT, {
				why: "一门编程语言",
				kind: "自成一项",
				target: "",
			}),
			"accepted",
		);
		await runReview();
		const connection = await client();
		try {
			const table = await read(connection);
			assert.equal(table.get("Java")?.excluded, false);
			assert.equal(table.get("Java")?.canonical, "Java");
		} finally {
			connection.release();
		}
	});
});

describe("退回重新判定", () => {
	const said: string[] = [];
	const report = (line: string) => said.push(line);

	test("同义链跨批生效，名字按完整语料的人数定，不依赖当前问题的参考词", async () => {
		await seedTable([]);
		await seed(
			Array.from({ length: 7 }, (_, i) => ({
				personId: `SYN${i}`,
				name: `合成人${i}`,
				segments: [
					{
						months: 12,
						extracted: {
							skills: [i < 4 ? "合成甲" : i < 6 ? "合成乙" : "合成丙"],
						},
					},
				],
			})),
		);
		const { collect } = await import("#/capabilities/corpus/judgment");
		const { applyJudgments, renameItems } = await import(
			"#/capabilities/corpus/vocabulary"
		);
		const connection = await client();
		try {
			const words = [
				{ word: "合成甲", people: 4 },
				{ word: "合成乙", people: 2 },
				{ word: "合成丙", people: 1 },
			];
			await collect(
				connection,
				reviewVersion(),
				words.slice(0, 2).map((one, i) => ({
					...one,
					writers: one.people,
					near: words.slice(i + 1, i + 2),
				})),
			);
			for (const question of await openWords(connection, reviewVersion())) {
				await submitPlacement(question.id, reviewVersion(), "agent:test", {
					kind: "同一件事",
					target: question.near[0]?.word,
					why: "合成同义链",
				});
				await applyJudgments(report);
			}
			await renameItems(report);
			const table = await read(connection);
			for (const { word } of words)
				assert.equal(table.get(word)?.canonical, "合成甲");
		} finally {
			connection.release();
		}
	});

	test("旧别名改归另一项，分批和逆序生效都不会把旧项带过去", async () => {
		const { collect } = await import("#/capabilities/corpus/judgment");
		const { applyJudgments } = await import("#/capabilities/corpus/vocabulary");
		await seed([
			{
				personId: "alias-rejudge-1",
				name: "合成别名重判人",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["甲", "乙", "丙", "丁"] },
					},
				],
			},
		]);
		for (const order of [
			["甲", "乙"],
			["乙", "甲"],
			["甲", "丙"],
			["丙", "甲"],
		]) {
			const source = order.includes("乙") ? "乙" : "丙";
			const target = source === "乙" ? "丙" : "乙";
			await seedTable([
				["甲", "甲", JUDGED],
				["乙", "甲", JUDGED],
				["丙", "丙", JUDGED],
			]);
			const connection = await client();
			try {
				await sendBack(report, {
					scope: "term",
					word: "甲",
					branch: false,
				});
				assert.equal(
					(await read(connection)).get("乙")?.canonical,
					"甲",
					"新判定前仍使用原来的词表",
				);
				await collect(connection, reviewVersion(), [
					{ word: "甲", people: 100, writers: 100, near: [] },
					{
						word: source,
						people: 10,
						writers: 10,
						near: [{ word: target, people: 1 }],
					},
				]);
				const questions = await openWords(connection, reviewVersion());
				for (const word of order) {
					const question = questions.find((one) => one.word === word);
					assert.ok(question);
					await submitPlacement(question.id, reviewVersion(), "agent:test", {
						kind: word === "甲" ? "自成一项" : "同一件事",
						target: word === "甲" ? "" : target,
						why: "纠正旧别名",
					});
					await applyJudgments(report);
				}
				const table = await read(connection);
				assert.equal(table.get("甲")?.canonical, "甲");
				assert.notEqual(table.get("乙")?.canonical, "甲");
				assert.equal(table.get("乙")?.canonical, table.get("丙")?.canonical);
				await collect(connection, reviewVersion(), [
					{
						word: source,
						people: 1,
						writers: 1,
						near: [{ word: "丁", people: 1 }],
					},
				]);
				const [next] = await openWords(connection, reviewVersion());
				assert.ok(next);
				await submitPlacement(next.id, reviewVersion(), "agent:test", {
					kind: "同一件事",
					target: "丁",
					why: "继续合并新同义关系",
				});
				await applyJudgments(report);
				const merged = await read(connection);
				assert.equal(merged.get("甲")?.canonical, "甲");
				for (const word of ["乙", "丙", "丁"])
					assert.equal(merged.get(word)?.canonical, "丁");
			} finally {
				connection.release();
			}
		}
	});

	test("同一个队列问题复用回答，人工退回后的新问题重新问，模型看到的文字不变", async () => {
		await seedTable([["合成纠错能力", "合成纠错能力", JUDGED]]);
		await seed([
			{
				personId: "retry-1",
				name: "合成纠错人",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["合成纠错能力"] },
					},
				],
			},
		]);
		const { collect } = await import("#/capabilities/corpus/judgment");
		const { judged } = await import("#/capabilities/corpus/judgment");
		const prompts: string[] = [];
		const restore = answerChat((_system, prompt) => {
			prompts.push(prompt);
			return {
				kind: prompts.length === 1 ? "不是能力" : "自成一项",
				target: "",
				why: "合成纠错",
			};
		});
		const connection = await client();
		try {
			const questions = [
				{ word: "合成纠错能力", people: 1, writers: 1, near: [] },
			];
			await collect(connection, reviewVersion(), questions);
			const answer = async () => {
				await solveOnce(report);
				return (await judged(connection, reviewVersion())).map(
					(r) => r.judgment,
				);
			};
			const first = await answer();
			assert.deepEqual(await answer(), first);
			assert.equal(prompts.length, 1);
			await sendBack(report, { scope: "all" });
			await collect(connection, reviewVersion(), questions);
			const fresh = await answer();
			assert.notDeepEqual(fresh, first);
			assert.equal(prompts.length, 2);
			assert.equal(prompts[0], prompts[1]);
		} finally {
			restore();
			connection.release();
		}
	});

	test("退回作废范围内的旧问题，范围外的在途回答仍可提交", async () => {
		await seedTable([
			["培训", "培训", JUDGED],
			["Java", "Java", JUDGED],
		]);
		await seed([
			{
				personId: "rejudge-1",
				name: "合成退回人",
				segments: [
					{
						kind: "external",
						months: 12,
						extracted: { skills: ["培训", "Java"] },
					},
				],
			},
		]);
		const { collect } = await import("#/capabilities/corpus/judgment");
		const connection = await client();
		try {
			await collect(connection, reviewVersion(), [
				{ word: "培训", people: 1, writers: 1, near: [] },
				{ word: "Java", people: 1, writers: 1, near: [] },
			]);
			const old = await openWords(connection, reviewVersion());
			await sendBack(report, {
				scope: "term",
				word: "培训",
				branch: false,
			});
			for (const question of old) {
				assert.equal(
					await submitPlacement(question.id, reviewVersion(), "agent:test", {
						kind: "自成一项",
						target: "",
						why: "合成",
					}),
					question.word === "培训" ? "missing" : "accepted",
				);
			}
		} finally {
			connection.release();
		}
	});

	async function back(rejudge: Rejudge): Promise<string[]> {
		await seedTable([
			["培训", "培训", JUDGED],
			["培训工作", "培训", JUDGED],
			["销售培训", "销售培训", JUDGED, "培训"],
			["销售培训课", "销售培训", JUDGED],
			["门店销售培训", "门店销售培训", JUDGED, "销售培训"],
			["Java", "Java", JUDGED],
			["周报", "周报", JUDGED, undefined, true],
		]);
		await sendBack(report, rejudge);
		return unjudged();
	}

	test("一项连同它的其他写法；给的是别名也认到这一项", async () => {
		assert.deepEqual(
			await back({ branch: false, scope: "term", word: "培训工作" }),
			["培训", "培训工作"],
		);
		assert.match(said.at(-1) ?? "", /「培训工作」退回重新判定，共 2 个词/);
	});

	test("带细分时沿归属一层层往下，各带各的其他写法", async () => {
		assert.deepEqual(
			await back({ branch: true, scope: "term", word: "培训" }),
			["培训", "培训工作", "销售培训", "销售培训课", "门店销售培训"].sort(),
		);
		assert.match(said.at(-1) ?? "", /「培训」连同它的细分退回重新判定/);
	});

	test("判成不是能力的全部词", async () => {
		assert.deepEqual(await back({ scope: "excluded" }), ["周报"]);
	});

	test("整张词表", async () => {
		assert.equal((await back({ scope: "all" })).length, 7);
		assert.match(said.at(-1) ?? "", /整张词表退回重新判定，共 7 个词/);
	});
});

test("内置判定方读到 invalid 后可修正同一词，首份有效回答进入队列", async () => {
	await seedTable([]);
	await seed([
		{
			personId: "invalid-retry-1",
			name: "合成修正人",
			segments: [
				{
					kind: "external",
					months: 12,
					extracted: { skills: ["样例词"] },
				},
			],
		},
	]);
	const { collect, judged } = await import("#/capabilities/corpus/judgment");
	const connection = await client();
	let attempts = 0;
	const restore = answerChat(() =>
		++attempts === 1
			? { kind: "同一件事", target: "样例词", why: "无效自指" }
			: { kind: "自成一项", target: "", why: "修正" },
	);
	try {
		await collect(connection, reviewVersion(), [
			{ word: "样例词", people: 1, writers: 1, near: [] },
		]);
		await solveOnce();
		assert.equal(attempts, 2);
		assert.deepEqual(
			(await judged(connection, reviewVersion())).map((r) => r.judgment),
			[{ kind: "自成一项", target: "", why: "修正" }],
		);
	} finally {
		restore();
		connection.release();
	}
});

test("一轮的时间用完就停：判完的页已经生效，剩下的词留到下一轮", async () => {
	await seedTable([]);
	await seed([
		{
			personId: "t1",
			name: "限时样例",
			segments: [
				{
					kind: "external",
					months: 12,
					extracted: {
						skills: Array.from({ length: 45 }, (_, i) => `限时能力${i}号`),
					},
				},
			],
		},
	]);
	let calls = 0;
	const restore = answerChat(async () => {
		calls++;
		await new Promise((resolve) => setTimeout(resolve, 40));
		return { kind: "自成一项", target: "", why: "合成" };
	});
	try {
		const said = await runReview(null, 150);
		const timed = calls;
		assert.ok(timed < 45, `到时间后不再问新的词，实际问了 ${timed} 次`);
		assert.match(
			said.join("\n"),
			/这一轮的时间用完了，还有 \d+ 个词留到下一轮判/,
		);
		const { rows } = await pool.query<{ judged: number }>(
			"select count(*)::int as judged from term where reviewed_at is not null",
		);
		assert.ok(rows[0]?.judged, "时限内判完的词已经写进词表");
		assert.ok((rows[0]?.judged ?? 0) < 45);

		assert.deepEqual(await runReview(null, 0).then(() => calls), timed);

		const reason = new Error("合成的停止请求");
		const stop = new AbortController();
		const stopped = runReview(null, 60_000, stop.signal);
		while (calls === timed) await new Promise((r) => setTimeout(r, 5));
		stop.abort(reason);
		await assert.rejects(stopped, reason);
		assert.ok(calls < 45, `被要求停下后不再问新的词，实际问了 ${calls} 次`);
		await runReview();
		assert.deepEqual(await openList(), []);
		assert.deepEqual(await unjudged(), []);
	} finally {
		restore();
	}
});

test("只有一个人写过的岗位名不送判，也不作参考词；技能和大家都写的岗位名照送", async () => {
	await seedTable([]);
	const titled = (title: string, skills: string[] = []) => [
		{ kind: "external" as const, months: 12, title, extracted: { skills } },
	];
	await seed([
		{ personId: "v1", name: "合成戊", segments: titled("合成戊的顾问") },
		{ personId: "v2", name: "合成己", segments: titled("共写顾问") },
		{ personId: "v3", name: "合成庚", segments: titled("共写顾问") },
		{
			personId: "v4",
			name: "合成辛",
			segments: titled("顾问建模", ["顾问建模", "顾问测绘"]),
		},
	]);
	const asked: string[] = [];
	const restore = answerByWord({}, asked);
	try {
		await runReview();
	} finally {
		restore();
	}
	const ours = asked.map(askedWord).filter((word) => word.includes("顾问"));
	assert.deepEqual([...new Set(ours)].sort(), [
		"共写顾问",
		"顾问建模",
		"顾问测绘",
	]);
	assert.ok(!asked.join("\n").includes("合成戊"));
});

test("失去直接写法的历史标准词（coined=false）不会借 writers=0 重新进 blind，哪怕退回重判", async () => {
	await seedTable([
		["历史单人顾问A", "历史单人顾问A", JUDGED],
		["子顾问B", "子顾问B", JUDGED, "历史单人顾问A"],
		["别名顾问C", "历史单人顾问A", JUDGED],
	]);
	const titled = (title: string) => [
		{ kind: "external" as const, months: 12, title },
	];
	// 历史单人顾问A 已没有任何经历在写（writers = 0），但通过子词与别名仍在 term_in_use 里（people >= 2）。
	await seed([
		{ personId: "leg-1", name: "合成历史甲", segments: titled("子顾问B") },
		{ personId: "leg-2", name: "合成历史乙", segments: titled("子顾问B") },
		{ personId: "leg-3", name: "合成历史丙", segments: titled("别名顾问C") },
		{ personId: "leg-4", name: "合成历史丁", segments: titled("别名顾问C") },
		{ personId: "leg-5", name: "合成历史戊", segments: titled("新顾问D") },
		{ personId: "leg-6", name: "合成历史己", segments: titled("新顾问D") },
	]);
	const asked: string[] = [];
	const restore = answerByWord(
		{
			新顾问D: { why: "归入上位", kind: "属于", target: "凭空起的顾问上位" },
			凭空起的顾问上位: { why: "独立", kind: "自成一项", target: "" },
		},
		asked,
	);
	try {
		await runReview({
			scope: "term",
			word: "历史单人顾问A",
			branch: false,
		});
		// 第二轮验证：凭空起出的上位名（coined=true, writers=0）照样会进队列判一次。
		await runReview();
	} finally {
		restore();
	}
	assert.ok(
		!asked.join("\n").includes("历史单人顾问A"),
		`历史单人标准词绝不能进 blind：${asked.join("\n---\n")}`,
	);
	assert.ok(
		asked.some((prompt) => askedWord(prompt) === "凭空起的顾问上位"),
		"判定方凭空起出的上位名（coined=true）照样能判一次",
	);
});

test("已入队的词或参考词后来掉到只剩一人时，领题立刻拦下，下一轮清理并按新参考词重收", async () => {
	const before = process.env.REVIEW_JUDGE;
	process.env.REVIEW_JUDGE = "external";
	try {
		await seedTable([]);
		const titled = (title: string) => [
			{ kind: "external" as const, months: 12, title },
		];
		await seed([
			{ personId: "drop-1", name: "合成撤甲", segments: titled("星海调度岗") },
			{ personId: "drop-2", name: "合成撤乙", segments: titled("星海调度岗") },
			{ personId: "drop-3", name: "合成撤丙", segments: titled("星海调度台") },
			{ personId: "drop-4", name: "合成撤丁", segments: titled("星海调度台") },
		]);
		await runReview();
		const initialTarget = await openWord("星海调度岗");
		const initialPeer = await openWord("星海调度台");
		assert.ok(initialTarget);
		assert.ok(initialPeer);
		assert.ok(
			initialPeer.near.some((one) => one.word === "星海调度岗"),
			"入队时两词互为参考词",
		);

		// 删掉其中一个写「星海调度岗」的人：现在只剩 1 人写，立刻不再满足分享门槛。
		await pool.query("delete from person where person_id = 'drop-2'");
		const { claimReviewBatch } = await import(
			"#/capabilities/corpus/work-queue"
		);
		const claimed = await claimReviewBatch(200);
		assert.ok(
			!claimed.words.some(
				(w) =>
					w.word === "星海调度岗" ||
					w.near.some((n) => n.word === "星海调度岗"),
			),
			"未等下一轮整理，领题就已经把失效待判词和带失效参考词的行都拦下",
		);
		assert.equal(await openWord("星海调度岗"), undefined);
		assert.equal(await openWord("星海调度台"), undefined);

		// 下一轮整理清理陈旧行后，「星海调度台」按当下干净的参考词重收且生成新 inputKey；「星海调度岗」不再入队。
		await runReview();
		assert.equal(await openWord("星海调度岗"), undefined);
		const refreshed = await openWord("星海调度台");
		assert.ok(refreshed, "仍满足门槛的词已按新参考词重新入队");
		assert.ok(!refreshed.near.some((one) => one.word === "星海调度岗"));
		assert.notEqual(refreshed.inputKey, initialPeer.inputKey);
	} finally {
		if (before === undefined) delete process.env.REVIEW_JUDGE;
		else process.env.REVIEW_JUDGE = before;
	}
});

test("领题后排队等并发槽期间失去分享资格的词与参考词，轮到发送前被拦下，不进 blind", async () => {
	await seedTable([]);
	const { collect } = await import("#/capabilities/corpus/judgment");
	const fillers = Array.from({ length: 8 }, (_, i) => `并发槽${i}号`);
	await seed([
		{
			personId: "slot-skill",
			name: "合成并发槽",
			segments: [
				{ kind: "external", months: 12, extracted: { skills: fillers } },
			],
		},
		{
			personId: "slot-drop-1",
			name: "合成失格甲",
			segments: [{ kind: "external", months: 12, title: "并发失效岗" }],
		},
		{
			personId: "slot-drop-2",
			name: "合成失格乙",
			segments: [{ kind: "external", months: 12, title: "并发失效岗" }],
		},
		{
			personId: "slot-peer-1",
			name: "合成同行甲",
			segments: [{ kind: "external", months: 12, title: "并发失效同行" }],
		},
		{
			personId: "slot-peer-2",
			name: "合成同行乙",
			segments: [{ kind: "external", months: 12, title: "并发失效同行" }],
		},
	]);
	// 先入队 8 个占满并发槽的技能，再入队第 9、10 题（待判词自身失格、参考词失格）。
	await collect(pool, reviewVersion(), [
		...fillers.map((word) => ({ word, people: 1, writers: 1, near: [] })),
		{ word: "并发失效岗", people: 2, writers: 2, near: [] },
		{
			word: "并发失效同行",
			people: 2,
			writers: 2,
			near: [{ word: "并发失效岗", people: 2 }],
		},
	]);
	let active = 0;
	let releaseSlots: (() => void) | undefined;
	const gate = new Promise<void>((resolve) => {
		releaseSlots = resolve;
	});
	const asked: string[] = [];
	const restore = answerChat(async (_system, prompt) => {
		asked.push(prompt);
		active++;
		if (active === 8) {
			// 前 8 题全部占住并发槽时删掉一人，使第 9 题自身和第 10 题参考词同时失去分享资格。
			await pool.query("delete from person where person_id = 'slot-drop-2'");
			releaseSlots?.();
		} else if (active < 8) {
			await gate;
		}
		return { kind: "自成一项", target: "", why: "合成并发槽" };
	});
	try {
		await solveOnce();
	} finally {
		releaseSlots?.();
		restore();
	}
	assert.deepEqual(asked.map(askedWord).sort(), fillers.sort());
	assert.ok(
		!asked.join("\n").includes("并发失效岗"),
		`失格词与失格参考词绝不能发进 blind：${asked.join("\n---\n")}`,
	);
});

test("首次外发后失去分享资格：纠正重答、HTTP 503 与连接失败重试均不再向 blind 重发", async () => {
	const { collect } = await import("#/capabilities/corpus/judgment");
	for (const kind of ["invalid", "http503", "network"] as const) {
		await seedTable([]);
		const word = `重试失格_${kind}`;
		const dropPerson = `retry-drop-${kind}-2`;
		await seed([
			{
				personId: `retry-drop-${kind}-1`,
				name: "合成重试甲",
				segments: [{ kind: "external", months: 12, title: word }],
			},
			{
				personId: dropPerson,
				name: "合成重试乙",
				segments: [{ kind: "external", months: 12, title: word }],
			},
		]);
		await collect(pool, reviewVersion(), [
			{ word, people: 2, writers: 2, near: [] },
		]);

		let outbound = 0;
		const drop = () =>
			pool.query("delete from person where person_id = $1", [dropPerson]);

		if (kind === "invalid") {
			const restore = answerChat(async () => {
				outbound++;
				await drop();
				return { kind: "同一件事", target: "外人", why: "故意不合格" };
			});
			try {
				await solveOnce();
			} finally {
				restore();
			}
		} else {
			const realFetch = globalThis.fetch;
			const realRandom = Math.random;
			Math.random = () => 0;
			globalThis.fetch = (async () => {
				outbound++;
				await drop();
				if (kind === "http503")
					return new Response("busy", {
						status: 503,
						headers: { "retry-after-ms": "1" },
					});
				throw new TypeError("socket hang up");
			}) as unknown as typeof fetch;
			try {
				await solveOnce();
			} finally {
				globalThis.fetch = realFetch;
				Math.random = realRandom;
			}
		}
		assert.equal(
			outbound,
			1,
			`${kind}：首次外发后已失格，重发必须被 beforeSend 当场拦下`,
		);
	}
});

test("退回重判与迟到提交并发交错：行锁序列化，旧回答绝不会污染重收后的同名新题", async () => {
	const { collectWords } = await import("#/capabilities/corpus/vocabulary");
	await seedTable([["并发重判词", "并发重判词", JUDGED]]);
	await seed([
		{
			personId: "race-1",
			name: "合成竞态人",
			segments: [
				{
					kind: "external",
					months: 12,
					extracted: { skills: ["并发重判词"] },
				},
			],
		},
	]);
	const noop = () => {};

	// 场景一：旧提交先锁住队列行，退回重判必须等它提交后再一并清掉旧行与刚写入的结论。
	await pool.query(
		"update term set reviewed_at = null where word = '并发重判词'",
	);
	await collectWords(noop);
	const first = await openWord("并发重判词");
	assert.ok(first);
	const conn1 = await client();
	try {
		await conn1.query("begin");
		assert.equal(
			await submitPlacementIn(conn1, first.id, reviewVersion(), "agent:old", {
				kind: "不是能力",
				target: "",
				why: "旧提交",
			}),
			"accepted",
		);
		let sendBackDone = false;
		const sending = sendBack(noop, {
			scope: "term",
			word: "并发重判词",
			branch: false,
		}).then(() => {
			sendBackDone = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 60));
		assert.equal(sendBackDone, false, "旧提交持行锁期间退回重判必须等待");
		await conn1.query("commit");
		await sending;
	} finally {
		await conn1.query("rollback").catch(() => {});
		conn1.release();
	}
	await collectWords(noop);
	const reopened = await openWord("并发重判词");
	assert.ok(reopened, "重收后的同名新题仍处于待判，未被旧提交劫持");
	assert.equal(reopened.inputKey, first.inputKey);
	assert.equal(
		(
			await pool.query(
				"select from conclusion where kind = 'review' and output ->> 'word' = '并发重判词'",
			)
		).rowCount,
		0,
	);

	// 场景二：退回重判先删行并持锁，迟到提交阻塞直至其提交，醒来后返回 missing 且不写结论。
	const conn2 = await client();
	let latePromise: Promise<string>;
	try {
		await conn2.query("begin");
		await conn2.query("delete from review_word where id = $1", [reopened.id]);
		latePromise = submitPlacement(reopened.id, reviewVersion(), "agent:late", {
			kind: "不是能力",
			target: "",
			why: "迟到提交",
		});
		await new Promise((resolve) => setTimeout(resolve, 60));
		await conn2.query("commit");
	} finally {
		await conn2.query("rollback").catch(() => {});
		conn2.release();
	}
	assert.equal(await latePromise, "missing");
	assert.equal(
		(
			await pool.query(
				"select from conclusion where kind = 'review' and output ->> 'word' = '并发重判词'",
			)
		).rowCount,
		0,
	);
});
