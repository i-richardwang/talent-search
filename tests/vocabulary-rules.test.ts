import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Member } from "#/capabilities/corpus/judgment";
import {
	conform,
	type Decision,
	interleave,
	nearest,
	place,
	rename,
	type Table,
	type Verdict,
	validate,
} from "#/capabilities/corpus/vocabulary-rules";

const NOW = new Date("2026-01-08T00:00:00Z");
const BEFORE = new Date("2026-01-01T00:00:00Z");

function tableOf(rows: [string, string, (string | null)?, boolean?][]): Table {
	return new Map(
		rows.map(([word, canonical, parent, excluded]) => [
			word,
			{
				canonical,
				aliasSentBack: false,
				excluded: excluded ?? false,
				coined: false,
				parent: parent ?? null,
				reviewedAt: BEFORE,
			},
		]),
	);
}

const member = (word: string, people = 1): Member => ({ people, word });

function shapeOf(table: Table) {
	return Object.fromEntries(
		[...table].map(([one, decision]: [string, Decision]) => [
			one,
			decision.excluded
				? "不是能力"
				: decision.canonical !== one
					? `=${decision.canonical}`
					: (decision.parent ?? ""),
		]),
	);
}

function judge(
	table: Table,
	word: Member,
	verdict: Verdict,
	near: Member[] = [],
) {
	place(table, word.word, verdict, NOW);
	rename(table, new Map([word, ...near].map((one) => [one.word, one.people])));
	validate(table);
	return shapeOf(table);
}

describe("校验判定方的原话", () => {
	const near = ["数据分析", "数据统计"];

	test("四种位置各认一种写法", () => {
		assert.deepEqual(
			conform({ kind: "同一件事", target: "数据分析", why: "" }, "数分", near),
			{ as: "数据分析", kind: "same" },
		);
		assert.deepEqual(
			conform({ kind: "属于", target: "分析", why: "" }, "数分", near),
			{ kind: "under", parent: "分析", coined: true },
		);
		assert.deepEqual(
			conform({ kind: "自成一项", target: "", why: "" }, "数分", near),
			{ kind: "alone" },
		);
		assert.deepEqual(
			conform({ kind: "不是能力", target: "", why: "" }, "数分", near),
			{ kind: "excluded" },
		);
	});

	test("同一件事只能指向参考词", () => {
		assert.equal(
			conform({ kind: "同一件事", target: "分析", why: "" }, "数分", near),
			null,
		);
	});

	test("较长的英文名可以选为上级参考词", () => {
		const target = "Example Cloud Toolkit";
		const raw = { kind: "属于", target, why: "" };
		assert.deepEqual(conform(raw, "示例组件", [target]), {
			kind: "under",
			parent: target,
			coined: false,
		});
		assert.equal(conform(raw, "示例组件", []), null);
	});

	test("判定方起的上位名字再判时，归属只能指向参考词，不能另起新名字", () => {
		const said = (target: string) =>
			conform({ kind: "属于", target, why: "" }, "分析", near, false);
		assert.deepEqual(said("数据分析"), {
			kind: "under",
			parent: "数据分析",
			coined: false,
		});
		assert.equal(said("通用能力"), null);
	});

	test("指向自己、缺目标、归属名太长、不认识的位置都不成判断", () => {
		const said = (kind: string, target: string) =>
			conform({ kind, target, why: "" }, "数分", [...near, "数分"]);
		assert.equal(said("同一件事", "数分"), null);
		assert.equal(said("属于", "数分"), null);
		assert.equal(said("属于", ""), null);
		assert.equal(said("属于", "一".repeat(17)), null);
		assert.equal(said("合并", "数据分析"), null);
		assert.equal(conform({ kind: "属于", target: "分析" }, "数分", near), null);
		assert.equal(conform("属于 分析", "数分", near), null);
	});

	test("起的名字折叠全半角，原样命中的参考词保留写法；只有凭空起出的上位名才标 coined", () => {
		assert.deepEqual(
			conform({ kind: "属于", target: " ＢＩ ", why: "" }, "数分", near),
			{ kind: "under", parent: "BI", coined: true },
		);
		assert.deepEqual(
			conform({ kind: "属于", target: "ＢＩ", why: "" }, "数分", ["ＢＩ"]),
			{ kind: "under", parent: "ＢＩ", coined: false },
		);
		const table = tableOf([["历史旧词", "历史旧词"]]);
		place(
			table,
			"数分",
			{ kind: "under", parent: "新上位名", coined: true },
			NOW,
		);
		place(
			table,
			"数分二",
			{ kind: "under", parent: "历史旧词", coined: true },
			NOW,
		);
		assert.equal(table.get("新上位名")?.coined, true);
		assert.equal(table.get("数分")?.coined, false);
		assert.equal(table.get("历史旧词")?.coined, false);
	});
});

describe("找参考词", () => {
	test("按字面重合的多少从近到远，不含它自己，没有共同片段的不算", () => {
		const pool = ["数据分析", "数据挖掘", "销售数据分析", "用户增长", "数据"];
		assert.deepEqual(nearest(pool)("数据分析"), [
			"销售数据分析",
			"数据",
			"数据挖掘",
		]);
	});

	test("不分大小写、全半角与空格", () => {
		const near = nearest(["JavaScript", "ＪＡＶＡ 开发", "Python"]);
		assert.deepEqual(near("java"), ["ＪＡＶＡ 开发", "JavaScript"]);
	});

	test("候选再多也只取最近的几个", () => {
		const pool = Array.from({ length: 20 }, (_, index) => `数据${index}`);
		assert.equal(nearest(pool)("数据").length, 8);
	});

	test("字面相近的和常写在一起的轮流各取一个，去重后封顶", () => {
		assert.deepEqual(interleave(["甲", "乙", "丙"], ["乙", "丁"], 3), [
			"甲",
			"乙",
			"丁",
		]);
	});
});

describe("同一件事", () => {
	test("同义链与环按不同顺序生效，始终合并整个等价类", () => {
		const words = [member("甲", 100), member("乙", 10), member("丙", 1)];
		for (const links of [
			[1, 2, 0],
			[1, 2, 1],
		]) {
			for (const order of [
				[0, 1, 2],
				[2, 1, 0],
				[1, 0, 2],
			]) {
				const table: Table = new Map();
				for (const i of order) {
					const word = words[i];
					const target = words[links[i] as number];
					assert.ok(word && target);
					judge(
						table,
						word,
						{ kind: "same", as: target.word },
						words.filter((one) => one.word !== word.word),
					);
				}
				assert.equal(
					new Set([...table.values()].map((d) => d.canonical)).size,
					1,
				);
				for (const word of words) {
					assert.deepEqual(table.get(word.word)?.reviewedAt, NOW);
					assert.equal(table.get(word.word)?.canonical, "甲");
				}
			}
		}
	});

	test("退回的别名在任一端都只改归自身，人数决定标准词，新关系仍可传递", () => {
		for (const [source, target] of [
			["乙", "丙"],
			["丙", "乙"],
		] as const) {
			for (const head of ["乙", "丙"]) {
				const table = tableOf([
					["甲", "甲"],
					["乙", "甲"],
					["甲的细项", "甲的细项", "甲"],
					["丙", "丙"],
					["丙的旧别名", "丙"],
					["丙的别名", "丙"],
				]);
				for (const word of ["乙", "丙的旧别名"]) {
					const decision = table.get(word);
					assert.ok(decision);
					decision.aliasSentBack = true;
					decision.reviewedAt = null;
				}
				const people = new Map([
					["乙", head === "乙" ? 100 : 10],
					["丙", head === "丙" ? 100 : 10],
					["丁", 1],
				]);
				place(table, source, { kind: "same", as: target }, NOW);
				rename(table, people);
				validate(table);
				assert.equal(table.get("甲")?.canonical, "甲");
				assert.equal(table.get("甲的细项")?.parent, "甲");
				for (const word of ["乙", "丙", "丙的别名", "丙的旧别名"])
					assert.equal(table.get(word)?.canonical, head);
				assert.equal(table.get("乙")?.aliasSentBack, false);
				assert.equal(table.get("丙的旧别名")?.aliasSentBack, true);
				assert.equal(table.get("丙的别名")?.aliasSentBack, false);
				assert.deepEqual(table.get(source)?.reviewedAt, NOW);
				if (target === "乙") assert.equal(table.get("乙")?.reviewedAt, null);

				place(table, "丁", { kind: "same", as: "乙" }, NOW);
				rename(table, people);
				validate(table);
				for (const word of ["乙", "丙", "丁"])
					assert.equal(table.get(word)?.canonical, head);
				assert.equal(table.get("甲")?.canonical, "甲");
				assert.equal(table.get("丙的旧别名")?.aliasSentBack, true);
			}
		}
	});

	test("合成的一项用人多的写法当名字，时间只记在被判的词上", () => {
		const table: Table = new Map();
		assert.deepEqual(
			judge(table, member("数分", 2), { as: "数据分析", kind: "same" }, [
				member("数据分析", 40),
			]),
			{ 数分: "=数据分析", 数据分析: "" },
		);
		assert.deepEqual(table.get("数分")?.reviewedAt, NOW);
	});

	test("被判的词人更多时它做标准写法，那一项的写法、细词和归属都跟过来", () => {
		const table = tableOf([
			["分析", "分析"],
			["数分", "数分", "分析"],
			["数据分析能力", "数分"],
			["销售数分", "销售数分", "数分"],
		]);
		assert.deepEqual(
			judge(table, member("数据分析", 40), { as: "数分", kind: "same" }, [
				member("数分", 9),
			]),
			{
				分析: "",
				数分: "=数据分析",
				数据分析: "分析",
				数据分析能力: "=数据分析",
				销售数分: "数据分析",
			},
		);
		assert.deepEqual(table.get("数分")?.reviewedAt, BEFORE);
	});

	test("标准词并进别的词，它名下的写法和细词一起过去", () => {
		const table = tableOf([
			["数分", "数分"],
			["数据分析能力", "数分"],
			["销售数分", "销售数分", "数分"],
			["数据分析", "数据分析"],
		]);
		assert.deepEqual(
			judge(table, member("数分", 3), { as: "数据分析", kind: "same" }, [
				member("数据分析", 40),
			]),
			{
				数分: "=数据分析",
				数据分析: "",
				数据分析能力: "=数据分析",
				销售数分: "数据分析",
			},
		);
	});

	test("并进自己下面的细词时不留下归属环", () => {
		const table = tableOf([
			["分析", "分析"],
			["数据分析", "数据分析", "分析"],
		]);
		assert.deepEqual(
			judge(table, member("分析", 3), { as: "数据分析", kind: "same" }, [
				member("数据分析", 40),
			]),
			{ 分析: "=数据分析", 数据分析: "" },
		);
	});

	test("参考词后来成了别名，就并到它的标准词上", () => {
		const table = tableOf([
			["数据分析", "数据分析"],
			["数分", "数据分析"],
		]);
		assert.partialDeepStrictEqual(
			judge(table, member("数据分析能力"), { as: "数分", kind: "same" }, [
				member("数分", 5),
				member("数据分析", 5),
			]),
			{ 数据分析能力: "=数据分析" },
		);
	});

	test("已经是同一项的再判一次只记时间，归属不动", () => {
		const table = tableOf([
			["分析", "分析"],
			["数据分析", "数据分析", "分析"],
			["数分", "数据分析"],
		]);
		assert.deepEqual(
			judge(table, member("数据分析", 40), { as: "数分", kind: "same" }),
			{ 分析: "", 数分: "=数据分析", 数据分析: "分析" },
		);
		assert.deepEqual(table.get("数据分析")?.reviewedAt, NOW);
	});

	test("指向不是能力的词不成立，这个词不记", () => {
		const table = tableOf([["策略会", "策略会", null, true]]);
		assert.deepEqual(
			place(table, "周会", { as: "策略会", kind: "same" }, NOW),
			[],
		);
		assert.equal(table.has("周会"), false);
	});
});

describe("属于", () => {
	test("起的名字表里没有就落成一行", () => {
		assert.deepEqual(
			judge(new Map(), member("销售数据分析"), {
				kind: "under",
				parent: "数据分析",
			}),
			{ 数据分析: "", 销售数据分析: "数据分析" },
		);
	});

	test("起的名字自己还没判过，被判的词记下时间", () => {
		const table: Table = new Map();
		judge(table, member("销售数据分析"), { kind: "under", parent: "数据分析" });
		assert.equal(table.get("数据分析")?.reviewedAt, null);
		assert.deepEqual(table.get("销售数据分析")?.reviewedAt, NOW);
	});

	test("归属写的是别名时取它的标准词", () => {
		const table = tableOf([
			["数据分析", "数据分析"],
			["数分", "数据分析"],
		]);
		assert.partialDeepStrictEqual(
			judge(table, member("销售数分"), { kind: "under", parent: "数分" }),
			{ 销售数分: "数据分析" },
		);
	});

	test("别名判成属于就拆出来，可以属于原来的标准词", () => {
		const table = tableOf([
			["数据分析", "数据分析"],
			["销售数据分析", "数据分析"],
		]);
		assert.deepEqual(
			judge(table, member("销售数据分析"), {
				kind: "under",
				parent: "数据分析",
			}),
			{ 数据分析: "", 销售数据分析: "数据分析" },
		);
	});

	test("会成环的归属不成立，这个词不记、表不动", () => {
		const table = tableOf([
			["分析", "分析"],
			["数据分析", "数据分析", "分析"],
			["数分", "数据分析"],
		]);
		const before = shapeOf(table);
		assert.deepEqual(
			place(table, "分析", { kind: "under", parent: "数据分析" }, NOW),
			[],
		);
		assert.deepEqual(
			place(table, "数据分析", { kind: "under", parent: "数分" }, NOW),
			[],
		);
		assert.deepEqual(shapeOf(table), before);
		assert.deepEqual(table.get("分析")?.reviewedAt, BEFORE);
	});

	test("归属于不是能力的词不成立，这个词不记", () => {
		const table = tableOf([["策略会", "策略会", null, true]]);
		assert.deepEqual(
			place(table, "周会", { kind: "under", parent: "策略会" }, NOW),
			[],
		);
		assert.equal(table.has("周会"), false);
	});
});

describe("自成一项", () => {
	test("别名拆出来，原来的归属清掉，名下的写法留着", () => {
		const table = tableOf([
			["分析", "分析"],
			["数据分析", "数据分析", "分析"],
			["数分", "数据分析"],
			["数据统计", "数据分析"],
		]);
		assert.partialDeepStrictEqual(
			judge(table, member("数据统计"), { kind: "alone" }),
			{
				数据统计: "",
			},
		);
		assert.deepEqual(judge(table, member("数据分析"), { kind: "alone" }), {
			分析: "",
			数分: "=数据分析",
			数据分析: "",
			数据统计: "",
		});
	});
});

describe("不是能力", () => {
	test("它名下的写法和属于它的词各自放开，退回成没判过", () => {
		const table = tableOf([
			["会议", "会议"],
			["开会", "会议"],
			["策略会", "策略会", "会议"],
		]);
		assert.deepEqual(judge(table, member("会议"), { kind: "excluded" }), {
			会议: "不是能力",
			开会: "",
			策略会: "",
		});
		assert.equal(table.get("开会")?.reviewedAt, null);
		assert.equal(table.get("策略会")?.reviewedAt, null);
		assert.deepEqual(table.get("会议")?.reviewedAt, NOW);
	});

	test("重判成能力就回到词表", () => {
		const table = tableOf([["定价", "定价", null, true]]);
		assert.deepEqual(judge(table, member("定价"), { kind: "alone" }), {
			定价: "",
		});
	});
});

describe("读表时的检查", () => {
	test("别名链、归属于别名、归属环、指向不是能力的词都拒绝", () => {
		assert.throws(
			() =>
				validate(
					tableOf([
						["甲", "乙"],
						["乙", "丙"],
						["丙", "丙"],
					]),
				),
			/自己又是别名/,
		);
		assert.throws(
			() =>
				validate(
					tableOf([
						["甲", "甲", "乙"],
						["乙", "丙"],
						["丙", "丙"],
					]),
				),
			/归属于一个别名/,
		);
		assert.throws(
			() =>
				validate(
					tableOf([
						["甲", "甲", "乙"],
						["乙", "乙", "甲"],
					]),
				),
			/成环/,
		);
		assert.throws(
			() =>
				validate(
					tableOf([
						["甲", "乙"],
						["乙", "乙", null, true],
					]),
				),
			/不是能力的词/,
		);
	});
});

describe("名字跟着人数", () => {
	test("标准写法没人写了，换成这一项里写的人最多的写法，归属和细词跟过来，时间不动", () => {
		const table = tableOf([
			["管理", "管理"],
			["项目节奏把控", "项目节奏把控", "管理"],
			["项目进度把控", "项目节奏把控"],
			["项目进度管理", "项目节奏把控"],
			["研发节奏把控", "研发节奏把控", "项目节奏把控"],
		]);
		rename(
			table,
			new Map([
				["项目进度把控", 6],
				["项目进度管理", 2],
			]),
		);
		validate(table);
		assert.deepEqual(shapeOf(table), {
			管理: "",
			项目节奏把控: "=项目进度把控",
			项目进度把控: "管理",
			项目进度管理: "=项目进度把控",
			研发节奏把控: "项目进度把控",
		});
		for (const decision of table.values())
			assert.deepEqual(decision.reviewedAt, BEFORE);
	});

	test("一样多时不换，退回还没重判的写法不当名字", () => {
		const table = tableOf([
			["数据分析", "数据分析"],
			["数分", "数据分析"],
			["数据挖掘", "数据分析"],
		]);
		const sentBack = table.get("数据挖掘");
		assert.ok(sentBack);
		sentBack.aliasSentBack = true;
		assert.deepEqual(
			rename(
				table,
				new Map([
					["数据分析", 3],
					["数分", 3],
					["数据挖掘", 50],
				]),
			),
			[],
		);
	});
});
